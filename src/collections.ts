/*
 * Jexl
 * Copyright 2020 Tom Shawver
 */

import type { Signature, Type } from './check/types.ts'
import type { GrammarFn } from './grammar.ts'
import type { JexlFunction, JexlValue } from './types.ts'

/**
 * A list as these functions read it. A lone value is a list of one and a
 * missing one is empty, so that a field which is sometimes a scalar and
 * sometimes an array, as VCF INFO fields are, needs no special case. A Set,
 * a Map or a plain object, such as samples keyed by name, gives its values.
 */
function toList(value: JexlValue): JexlValue[] {
  if (value == null) {
    return []
  }
  if (Array.isArray(value)) {
    return value
  }
  const held = value as unknown
  if (held instanceof Set || held instanceof Map) {
    return [...(held.values() as Iterable<JexlValue>)]
  }
  return isPlainObject(value) ? Object.values(value) : [value]
}

function isPlainObject(value: JexlValue): value is Record<string, JexlValue> {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const proto = Object.getPrototypeOf(value) as unknown
  return proto === Object.prototype || proto === null
}

/**
 * Marks the functions lambdas evaluate to. A collection function calls only
 * these, never a function an expression reads, since reads reach host
 * functions: `reduce(['x', body], ''.constructor.constructor)` built a
 * function from `body`, and `map` then ran it.
 */
export const LAMBDA = Symbol('lambda')

export type Lambda = JexlFunction & { [LAMBDA]?: true }

const identity = (value: JexlValue) => value

function callback(name: string, fn: JexlValue): JexlFunction {
  if (fn === undefined) {
    return identity
  }
  if (typeof fn !== 'function' || !(fn as Lambda)[LAMBDA]) {
    throw new TypeError(`${name}() expects a lambda, such as x => x > 1`)
  }
  return fn
}

/**
 * The numbers a list holds, each read through `fn` when there is one. A
 * boolean counts as 1 or 0, so `mean(samples, s => s.GQ > 90)` is the
 * fraction that pass; anything else that is not a number is skipped, as
 * bcftools skips a missing value.
 */
function numbers(name: string, list: JexlValue, fn: JexlValue) {
  const read = callback(name, fn)
  const out: number[] = []
  for (const item of toList(list)) {
    const value = read(item)
    if (typeof value === 'number' && !Number.isNaN(value)) {
      out.push(value)
    } else if (typeof value === 'boolean') {
      out.push(Number(value))
    }
  }
  return out
}

/**
 * The numbers `min` and `max` compare: a list and an optional lambda, as the
 * other aggregates take, or any number of values and lists, as `Math.max`
 * takes.
 */
function extremes(name: string, args: JexlValue[]) {
  const last = args.at(-1)
  if (typeof last !== 'function') {
    return numbers(name, args.flatMap(toList), undefined)
  }
  if (args.length > 2) {
    throw new TypeError(`${name}() takes a list and a lambda, or values`)
  }
  return numbers(name, args[0], last)
}

function sum(values: number[]) {
  let total = 0
  for (const value of values) {
    total += value
  }
  return total
}

// NaN orders against nothing, so it sorts with the missing values
const unordered = (value: JexlValue) => value == null || Number.isNaN(value)

function ascending(a: JexlValue, b: JexlValue) {
  return unordered(a)
    ? unordered(b)
      ? 0
      : 1
    : unordered(b)
      ? -1
      : (a as number) < (b as number)
        ? -1
        : (a as number) > (b as number)
          ? 1
          : 0
}

function sortBy(items: JexlValue[], key: JexlFunction) {
  return items
    .map((item) => ({ item, key: key(item) }))
    .sort((a, b) => ascending(a.key, b.key))
    .map(({ item }) => item)
}

/**
 * Whether a value, or any value of a list, lies from `lo` to `hi`, both
 * included, as SQL's BETWEEN. A missing value lies in no range.
 */
function between(value: JexlValue, lo: JexlValue, hi: JexlValue) {
  return (
    lo != null &&
    hi != null &&
    toList(value).some(
      (v) =>
        v != null &&
        (v as number) >= (lo as number) &&
        (v as number) <= (hi as number)
    )
  )
}

/** The functions every Jexl instance starts with. A host may replace any. */
export const collectionFunctions: Record<string, GrammarFn> = {
  between,
  any: (list, fn) => toList(list).some(callback('any', fn)),
  all: (list, fn) => toList(list).every(callback('all', fn)),
  count: (list, fn) =>
    fn === undefined
      ? toList(list).length
      : toList(list).filter(callback('count', fn)).length,
  map: (list, fn) => toList(list).map(callback('map', fn)),
  filter: (list, fn) => toList(list).filter(callback('filter', fn)),
  find: (list, fn) => toList(list).find(callback('find', fn)),
  sort: (list, fn) => {
    const items = [...toList(list)]
    const by = fn === undefined ? undefined : callback('sort', fn)
    return by === undefined
      ? items.sort(ascending)
      : by.length === 1
        ? sortBy(items, by)
        : items.sort((a, b) => by(a, b) as number)
  },
  sum: (list, fn) => sum(numbers('sum', list, fn)),
  mean: (list, fn) => {
    const values = numbers('mean', list, fn)
    return values.length > 0 ? sum(values) / values.length : undefined
  },
  median: (list, fn) => {
    const values = numbers('median', list, fn).sort((a, b) => a - b)
    const mid = values.length >> 1
    return values.length === 0
      ? undefined
      : values.length % 2
        ? values[mid]
        : (values[mid - 1]! + values[mid]!) / 2
  },
  min: (...args) => {
    const values = extremes('min', args)
    return values.length > 0
      ? values.reduce((a, b) => Math.min(a, b))
      : undefined
  },
  max: (...args) => {
    const values = extremes('max', args)
    return values.length > 0
      ? values.reduce((a, b) => Math.max(a, b))
      : undefined
  },
  reduce: (list, fn, ...initial) => {
    const items = toList(list)
    const step = callback('reduce', fn)
    const seeded = initial.length > 0
    let acc = seeded ? initial[0] : items[0]
    for (let i = seeded ? 0 : 1; i < items.length; i++) {
      acc = step(acc, items[i])
    }
    return acc
  }
}

const unknown: Type = { kind: 'unknown' }

const itemOf = (list: Type | undefined) =>
  list?.kind === 'list' ? list.of : unknown

const listOf = (of: Type, like?: Type): Type => ({
  kind: 'list',
  of,
  cardinality: like?.kind === 'list' ? like.cardinality : 'many'
})

const lambdaReturns = (fn: Type | undefined) =>
  fn?.kind === 'lambda' ? fn.returns : unknown

const test: Signature = {
  params: ['list', 'lambda'],
  optional: 1,
  returns: 'boolean'
}

const aggregate: Signature = {
  params: ['list', 'lambda'],
  optional: 1,
  returns: 'number'
}

const extreme: Signature = {
  params: [
    ['number', 'list'],
    ['number', 'list', 'lambda']
  ],
  variadic: true,
  returns: 'number'
}

/** How {@link check} reads a call of each of {@link collectionFunctions}. */
export const collectionSignatures: Record<string, Signature> = {
  between: {
    params: [['number', 'list'], 'number', 'number'],
    returns: 'boolean'
  },
  any: test,
  all: test,
  count: aggregate,
  map: {
    params: ['list', 'lambda'],
    returns: ([list, fn]) => listOf(lambdaReturns(fn), list)
  },
  filter: {
    params: ['list', 'lambda'],
    returns: ([list]) => listOf(itemOf(list))
  },
  find: {
    params: ['list', 'lambda'],
    returns: ([list]) => itemOf(list)
  },
  sort: {
    params: ['list', 'lambda'],
    optional: 1,
    returns: ([list]) => listOf(itemOf(list), list)
  },
  sum: aggregate,
  mean: aggregate,
  median: aggregate,
  min: extreme,
  max: extreme,
  reduce: {
    params: ['list', 'lambda', 'any'],
    optional: 1,
    returns: ([, fn]) => lambdaReturns(fn)
  }
}
