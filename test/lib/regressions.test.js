/*
 * Jexl
 * Copyright 2020 Tom Shawver
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

import Lexer from '../../src/Lexer.ts'
import { compileAst } from '../../src/evaluator/compile.ts'
import { getGrammar } from '../../src/grammar.ts'
import { Jexl } from '../../src/Jexl.ts'
import { JexlSyntaxError } from '../../src/index.ts'

let inst

describe('regressions', () => {
  beforeEach(() => {
    inst = new Jexl()
  })
  describe('string escapes', () => {
    it('unescapes every escaped backslash, not just the first', () => {
      expect(inst.eval(String.raw`"a\\b\\c"`)).toBe(String.raw`a\b\c`)
      expect(inst.eval(String.raw`'a\\b\\c'`)).toBe(String.raw`a\b\c`)
    })
    it('still unescapes a lone escaped backslash', () => {
      expect(inst.eval(String.raw`"a\\b"`)).toBe(String.raw`a\b`)
    })
    it('ends a string at the quote after an escaped backslash', () => {
      // the backslash escaped the closing quote, so the string ran on into
      // the next one
      expect(inst.eval(String.raw`'a\\' + 'b'`)).toBe(String.raw`a\b`)
      expect(inst.eval(String.raw`["a\\", "b"]`)).toEqual(['a\\', 'b'])
    })
  })
  describe('ternary', () => {
    it('evaluates an omitted alternate to undefined', () => {
      expect(inst.eval('1 == 2 ? "yes" : ')).toBeUndefined()
    })
    it('still supports the elvis form', () => {
      expect(inst.eval('"truthy" ? : "no"')).toBe('truthy')
    })
  })
  describe('empty expressions', () => {
    it('evaluates an empty expression to undefined', () => {
      expect(inst.eval('')).toBeUndefined()
    })
    it('evaluates a whitespace-only expression to undefined', () => {
      expect(inst.eval('   ')).toBeUndefined()
    })
  })
  describe('function pool lookups', () => {
    it('does not resolve inherited Object.prototype members', () => {
      expect(() => inst.eval('toString()')).toThrow(/is not defined/)
      expect(() => inst.eval('constructor()')).toThrow(/is not defined/)
      expect(() => inst.eval('hasOwnProperty("a")')).toThrow(/is not defined/)
    })
    it('still resolves defined functions with those names', () => {
      inst.addFunction('toString', () => 'ok')
      expect(inst.eval('toString()')).toBe('ok')
    })
  })
  describe('the in operator', () => {
    it('is false for an absent left operand against a string', () => {
      // every string contains '', so coercing a non-primitive left operand to
      // '' made these all true — including a missing feature attribute
      expect(inst.eval('missing in "abc"')).toBe(false)
      expect(inst.eval('nothing in "abc"', { nothing: null })).toBe(false)
    })
    it('is false for a structured left operand against a string', () => {
      expect(inst.eval('{} in "abc"')).toBe(false)
      expect(inst.eval('[1] in "abc"')).toBe(false)
    })
    it('still matches primitives as substrings', () => {
      expect(inst.eval('"a" in "abc"')).toBe(true)
      expect(inst.eval('"" in "abc"')).toBe(true)
      expect(inst.eval('2 in "123"')).toBe(true)
      expect(inst.eval('true in "is true"')).toBe(true)
      expect(inst.eval('"z" in "abc"')).toBe(false)
    })
    it('still tests membership of an array', () => {
      expect(inst.eval('1 in [1, 2]')).toBe(true)
      expect(inst.eval('missing in [1, 2]')).toBe(false)
    })
  })
  describe('calls written against a value', () => {
    beforeEach(() => {
      // written receiver-first, as everything in jbrowse's pool is
      inst.addFunction('split', (s, char) => String(s ?? '').split(char))
      inst.addFunction('get', (feature, key) => feature.get(key))
      inst.addFunction('nullary', () => 'no args')
    })
    it('passes the value the name was read from as the first argument', () => {
      // the receiver used to be dropped, so this called split(' ') and the
      // documented jbrowse recipe silently evaluated to a single space
      const context = { refName: 'chr1 with a description' }
      expect(inst.eval("refName.split(' ')[0]", context)).toBe('chr1')
      expect(inst.eval("split(refName, ' ')[0]", context)).toBe('chr1')
    })
    it('works for a receiver reached through a chain', () => {
      const context = { a: { b: 'x y' } }
      expect(inst.eval("a.b.split(' ')[1]", context)).toBe('y')
    })
    it('works for a receiver carrying methods of its own', () => {
      const feature = { get: (k) => ({ start: 42 })[k] }
      expect(inst.eval("feature.get('start')", { feature })).toBe(42)
      expect(inst.eval("get(feature, 'start')", { feature })).toBe(42)
    })
    it('leaves a plain call by name alone', () => {
      expect(inst.eval('nullary()')).toBe('no args')
      expect(inst.eval("split('a-b', '-')[1]", {})).toBe('b')
    })
    it('rejects a call whose subject is a subscript rather than a name', () => {
      expect(() => inst.eval("a['b']()", { a: { b: 1 } })).toThrow(
        /must be called by name/
      )
    })
  })
  describe('unterminated groups', () => {
    it('rejects a group left open before anything is placed in the tree', () => {
      // "(1" left the cursor null, so testing the cursor alone let the missing
      // ")" through and the expression evaluated as if it were closed
      expect(() => inst.eval('(1')).toThrow(/Unexpected end of expression/)
      expect(() => inst.eval('((1)')).toThrow(/Unexpected end of expression/)
      expect(() => inst.eval('(1 + 2')).toThrow(/Unexpected end of expression/)
    })
    it('still rejects the forms that were already caught', () => {
      expect(() => inst.eval('[1, 2')).toThrow(/Unexpected end of expression/)
      expect(() => inst.eval('{a: 1')).toThrow(/Unexpected end of expression/)
      expect(() => inst.eval('1 ? 2')).toThrow(/Unexpected end of expression/)
    })
    it('still accepts closed groups and completable subexpressions', () => {
      expect(inst.eval('(1)')).toBe(1)
      expect(inst.eval('((1 + 2) * 3)')).toBe(9)
      expect(inst.eval('1 ? 2 : 3')).toBe(2)
      expect(inst.eval('1 == 2 ? "yes" : ')).toBeUndefined()
    })
  })
  describe('__proto__ as a key', () => {
    it('makes it an own property of an object literal', () => {
      // a plain store invokes the prototype setter, so the literal used to
      // evaluate to {} and the value vanished
      const res = inst.eval('{"__proto__": 1, b: 2}')
      expect(Object.hasOwn(res, '__proto__')).toBe(true)
      expect(Object.getPrototypeOf(res)).toBe(Object.prototype)
      expect(res.b).toBe(2)
    })
    it('does not re-point the prototype of the produced object', () => {
      const res = inst.eval('{"__proto__": {"polluted": 1}}')
      expect(Object.getPrototypeOf(res)).toBe(Object.prototype)
      expect({}.polluted).toBeUndefined()
    })
    it('keeps an assignment to it an ordinary variable', () => {
      const context = {}
      expect(
        inst.eval('__proto__ = {"polluted": 1}; __proto__.polluted', context)
      ).toBe(1)
      expect(context).toEqual({})
      expect(Object.getPrototypeOf(context)).toBe(Object.prototype)
      expect({}.polluted).toBeUndefined()
    })
  })
  describe('reaching host functions', () => {
    it('reads constructor and __proto__ only as own properties', () => {
      expect(inst.eval("''.constructor.constructor")).toBeUndefined()
      expect(inst.eval('(x => 1).constructor')).toBeUndefined()
      expect(inst.eval("{}['__proto__']")).toBeUndefined()
      expect(inst.eval("xs['constructor']", { xs: [] })).toBeUndefined()
      expect(inst.eval('{constructor: 1}.constructor')).toBe(1)
      expect(
        inst.eval("o.__proto__ + o['constructor']", {
          o: JSON.parse('{"__proto__": 1, "constructor": 2}')
        })
      ).toBe(3)
    })
    it('cannot build and run a function from text', () => {
      expect(() =>
        inst.eval(
          "map([1], reduce(['x', 'return globalThis.pwned = 1'], ''.constructor.constructor))"
        )
      ).toThrow(/expects a lambda/)
      expect(globalThis.pwned).toBeUndefined()
    })
    it('cannot pollute Object.prototype', () => {
      inst.eval('reduce([{}.__proto__, {polluted: 1}], {}.constructor.assign)')
      expect({}.polluted).toBeUndefined()
    })
    it('calls only lambdas from a collection function', () => {
      const f = vi.fn((x) => x * 2)
      const context = { xs: [1, 2], f, F: Function }
      expect(inst.eval('map(xs, f)', context)).toEqual([1, 2])
      expect(inst.eval("reduce(['x', 'return 1'], F)", context)).toBe('x')
      expect(() => inst.eval('map(xs, 2)', context)).toThrow(/expects a lambda/)
      expect(inst.eval('map(xs, x => x * 2)', context)).toEqual([2, 4])
      expect(f).not.toHaveBeenCalled()
    })
    it('reads a function other than a lambda as undefined', () => {
      const host = { secret: vi.fn(() => 'ran') }
      expect(inst.eval('[].map')).toBeUndefined()
      expect(inst.eval("{}['__lookupGetter__']")).toBeUndefined()
      expect(inst.eval('h.secret', { h: host })).toBeUndefined()
      expect(inst.eval('s', { s: host.secret })).toBeUndefined()
      expect(inst.eval('f = x => x + 1; map([1], f)')).toEqual([2])
    })
    it('lets no coercion call a host function', () => {
      const secret = vi.fn(() => 41)
      const context = { h: { secret }, fns: [secret] }
      for (const exp of [
        '{valueOf: h.secret} + 1',
        "{toString: h.secret} + ''",
        '`${ {toJSON: h.secret} }`',
        '{valueOf: find(fns, f => true)} + 1',
        '`${ {toJSON: find(fns, f => true)} }`'
      ]) {
        try {
          inst.eval(exp, context)
        } catch {}
      }
      expect(secret).not.toHaveBeenCalled()
    })
    it('hands a registered function no host function', () => {
      const local = new Jexl()
      local.addFunction('call', (fn, arg) =>
        typeof fn === 'function' ? fn(arg) : 'no function'
      )
      const secret = vi.fn(() => 'ran')
      const context = { fns: [secret] }
      expect(local.eval('call(find(fns, f => true), 1)', context)).toBe(
        'no function'
      )
      expect(local.eval('call({}.toString, 1)')).toBe('no function')
      expect(local.eval('call(x => x + 1, 1)')).toBe(2)
      expect(secret).not.toHaveBeenCalled()
    })
    it('filters what getMember returns', () => {
      const local = new Jexl({ getMember: (subject, key) => subject[key] })
      expect(local.eval("''.constructor.constructor")).toBeUndefined()
      expect(local.eval("''['constructor']")).toBeUndefined()
      expect(local.eval('o.a', { o: { a: 1 } })).toBe(1)
    })
  })
  describe('removeOp', () => {
    it('is a no-op for an operator that is not in the grammar', () => {
      expect(() => inst.removeOp('@@')).not.toThrow()
      expect(inst.eval('1 + 2')).toBe(3)
    })
  })
  describe('Lexer', () => {
    it('does not mutate the array passed to getTokens', () => {
      const lexer = new Lexer(getGrammar())
      const elements = ['-', '5']
      expect(lexer.getTokens(elements)).toEqual([
        { type: 'literal', value: -5, raw: '-5' }
      ])
      expect(elements).toEqual(['-', '5'])
    })
  })
  describe('compiled closures', () => {
    // the AST is lowered to closures once at compile time; these pin the
    // semantics that lowering has to preserve across repeated evaluation
    it('reuses one compiled expression across many contexts', () => {
      const expr = inst.compile('a + b')
      expect(expr.eval({ a: 1, b: 2 })).toBe(3)
      expect(expr.eval({ a: 10, b: 20 })).toBe(30)
      expect(expr.eval({ a: 'x', b: 'y' })).toBe('xy')
    })
    it('short-circuits && and || on every evaluation, not just the first', () => {
      let calls = 0
      inst.addFunction('boom', () => {
        calls++
        return true
      })
      const expr = inst.compile('a && boom()')
      expect(expr.eval({ a: false })).toBe(false)
      expect(calls).toBe(0)
      expect(expr.eval({ a: true })).toBe(true)
      expect(calls).toBe(1)
      expect(expr.eval({ a: false })).toBe(false)
      expect(calls).toBe(1)
    })
    it('resolves functions registered after compilation', () => {
      const expr = inst.compile('later(2)')
      inst.addFunction('later', (x) => x * 3)
      expect(expr.eval()).toBe(6)
    })
    it('rebuilds fresh objects and arrays per evaluation', () => {
      const expr = inst.compile('{a: x}')
      const first = expr.eval({ x: 1 })
      const second = expr.eval({ x: 2 })
      expect(first).toEqual({ a: 1 })
      expect(second).toEqual({ a: 2 })
      expect(first).not.toBe(second)

      const arr = inst.compile('[x, x + 1]')
      expect(arr.eval({ x: 1 })).toEqual([1, 2])
      expect(arr.eval({ x: 5 })).toEqual([5, 6])
    })
    it('scopes assignment to each evaluation', () => {
      const expr = inst.compile('n = n + 1; n')
      const first = { n: 0 }
      const second = { n: 10 }
      expect(expr.eval(first)).toBe(1)
      expect(expr.eval(second)).toBe(11)
      expect(expr.eval(first)).toBe(1)
      expect(first).toEqual({ n: 0 })
      expect(second).toEqual({ n: 10 })
    })
    it('keeps each evaluation its own locals when one re-enters another', () => {
      const expr = inst.compile('x = n; n > 0 ? again(n - 1) : 0; x')
      inst.addFunction('again', (n) => expr.eval({ n }))
      expect(expr.eval({ n: 3 })).toBe(3)
    })
    it('lets no assignment reach the next evaluation of a reused context', () => {
      const expr = inst.compile('flag ? (s = "set") : 0; s')
      const context = { flag: true }
      expect(expr.eval(context)).toBe('set')
      context.flag = false
      expect(expr.eval(context)).toBeUndefined()
    })
    it('still reports an undefined function on each evaluation', () => {
      const expr = inst.compile('nope(1)')
      expect(() => expr.eval()).toThrow(/is not defined/)
      expect(() => expr.eval()).toThrow(/is not defined/)
    })
    it('recompiles interpolations of a template literal per evaluation', () => {
      const expr = inst.compile('`v=${a + 1}`')
      expect(expr.eval({ a: 1 })).toBe('v=2')
      expect(expr.eval({ a: 9 })).toBe('v=10')
    })
    it('rejects a corrupt AST node type', () => {
      expect(() => compileAst({ type: 'NotARealNode' }, getGrammar())).toThrow(
        /unknown node type/
      )
    })
  })
  describe('shared lexer cache', () => {
    // The Lexer memoizes the regex that splits an expression into elements, and
    // is now shared across every Expression a Jexl instance creates, so grammar
    // changes have to invalidate it. These all use multi-character operators,
    // whose characters are individually meaningful; a single-character operator
    // survives a stale regex because unmatched text becomes its own element.
    it('picks up a binaryOp added after an expression was evaluated', () => {
      expect(inst.eval('1 + 2')).toBe(3)
      inst.addBinaryOp('**', 40, (left, right) => left ** right)
      // a stale regex splits this into two '*' tokens and fails to parse
      expect(inst.eval('2 ** 3')).toBe(8)
    })
    it('picks up a unaryOp added after an expression was evaluated', () => {
      expect(inst.eval('1 + 2')).toBe(3)
      inst.addUnaryOp('!!', (right) => right * 2)
      // a stale regex reads this as '!' applied twice, giving `true`
      expect(inst.eval('!!5')).toBe(10)
    })
    it('picks up an op removed after an expression was evaluated', () => {
      expect(inst.eval('1 + 2')).toBe(3)
      inst.removeOp('==')
      // with the regex rebuilt, '==' splits into two assignment operators; a
      // stale regex would instead reject '==' as an unknown token
      expect(() => inst.eval('1 == 2')).toThrow(
        /Left side of assignment must be a variable name/
      )
    })
    it('keeps instances isolated from each other', () => {
      const other = new Jexl()
      inst.addBinaryOp('**', 40, (left, right) => left ** right)
      expect(inst.eval('2 ** 3')).toBe(8)
      expect(() => other.eval('2 ** 3')).toThrow()
    })
  })
  describe('unary minus', () => {
    it('negates a value that is not a numeric literal', () => {
      expect(inst.eval('-a', { a: 5 })).toBe(-5)
      expect(inst.eval('-(1 + 2)')).toBe(-3)
      expect(inst.eval('-x.y', { x: { y: 3 } })).toBe(-3)
      expect(inst.eval('-arr[0]', { arr: [7] })).toBe(-7)
    })
    it('negates the result of a function call', () => {
      inst.addFunction('double', (x) => x * 2)
      expect(inst.eval('-double(4)')).toBe(-8)
    })
    it('applies inside collections and ternaries', () => {
      expect(inst.eval('[-a, -1]', { a: 5 })).toEqual([-5, -1])
      expect(inst.eval('a ? -b : -c', { a: 1, b: 2, c: 3 })).toBe(-2)
    })
    it('composes with binary operators at the right precedence', () => {
      expect(inst.eval('-a + b', { a: 5, b: 2 })).toBe(-3)
      expect(inst.eval('-a * b', { a: 5, b: 2 })).toBe(-10)
      expect(inst.eval('1 + -a', { a: 5 })).toBe(-4)
      expect(inst.eval('-a == -5', { a: 5 })).toBe(true)
    })
    it('stacks, and still folds the sign into numeric literals', () => {
      expect(inst.eval('- -a', { a: 5 })).toBe(5)
      expect(inst.eval('1 - -2')).toBe(3)
      expect(inst.eval('1 - 2')).toBe(-1)
      expect(inst.eval('-1?-2:-3')).toBe(-2)
    })
    it('lexes a bare prefix minus as a unary operator', () => {
      const lexer = new Lexer(getGrammar())
      expect(lexer.tokenize('-a')).toEqual([
        { type: 'unaryOp', value: '-', raw: '-' },
        { type: 'identifier', value: 'a', raw: 'a' }
      ])
    })
    it('keeps the raw of a prefix minus separated from its operand', () => {
      // the raws concatenate back to the source, which is what the parser
      // quotes in its errors; the space used to land on the token before it
      const lexer = new Lexer(getGrammar())
      const src = '1 - - 2'
      expect(
        lexer
          .tokenize(src)
          .map((t) => t.raw)
          .join('')
      ).toBe(src)
      expect(
        lexer
          .tokenize('- x')
          .map((t) => t.raw)
          .join('')
      ).toBe('- x')
    })
  })
  describe('unary minus precedence', () => {
    it.each(['-2 ^ 2', '-x ^ 2', '!x ^ 2', '2 ^ -x ^ 2', 'y * -2 ^ 2'])(
      'must be parenthesized as the base of ^ in %s, as JS refuses -x ** 2',
      (expr) => {
        // both read as (-2) ^ 2 = 4, where mathematics reads -(2 ^ 2)
        expect(() => inst.compile(expr)).toThrow(
          /Parenthesize [-!]x \^ y as \([-!]x\) \^ y or [-!]\(x \^ y\)/
        )
      }
    )
    it('groups as parenthesized', () => {
      expect(inst.eval('(-2) ^ 2')).toBe(4)
      expect(inst.eval('-(2 ^ 2)')).toBe(-4)
      expect(inst.eval('(-x) ^ 2', { x: 2 })).toBe(4)
      expect(inst.eval('-(x ^ 2)', { x: 2 })).toBe(-4)
    })
    it('may be the exponent', () => {
      expect(inst.eval('2 ^ -x', { x: 2 })).toBe(0.25)
      expect(inst.eval('2 ^ -1')).toBe(0.5)
      expect(inst.eval('2 ^ -(2 ^ 2)')).toBe(2 ** -4)
    })
    it('still groups the looser operators around it', () => {
      expect(inst.eval('-x + 3', { x: 2 })).toBe(1)
      expect(inst.eval('-x * 3', { x: 2 })).toBe(-6)
      expect(inst.eval('-x.y', { x: { y: 4 } })).toBe(-4)
      expect(inst.eval('- -x', { x: 3 })).toBe(3)
      expect(inst.eval('!a == false', { a: 0 })).toBe(false)
    })
  })
  describe('relative paths', () => {
    // this fork removed array filtering expressions, and they are the only
    // construct that gives a relative path a root to resolve against. The
    // parser used to build one anyway and leave a throw in the compiled
    // closure, so the error surfaced at eval() rather than at compile()
    it('rejects a relative filter when the expression is parsed', () => {
      expect(() => inst.compile('a[.b > 1]')).toThrow(
        /Relative paths are not supported/
      )
      expect(() => inst.eval('a[.b > 1]', { a: [] })).toThrow(
        /Relative paths are not supported/
      )
    })
    it('rejects a leading dot, which silently meant nothing', () => {
      // `.foo` read from the relative context, which always defaulted to the
      // plain context, making it an obscure spelling of `foo`
      expect(() => inst.eval('.foo', { foo: 1 })).toThrow(
        /Relative paths are not supported/
      )
    })
    it('still accepts subscripts and chains, which are not relative', () => {
      expect(inst.eval('a[0]', { a: [7] })).toBe(7)
      expect(inst.eval('a["b"]', { a: { b: 8 } })).toBe(8)
      expect(inst.eval('a[b]', { a: { k: 9 }, b: 'k' })).toBe(9)
      expect(inst.eval('a[0].b', { a: [{ b: 3 }] })).toBe(3)
      expect(inst.eval('a.b.c', { a: { b: { c: 4 } } })).toBe(4)
      expect(inst.eval('{a: 1}.a')).toBe(1)
      expect(inst.eval('-a.b', { a: { b: 2 } })).toBe(-2)
    })
  })
  describe('assignment', () => {
    it('assigns a ternary rather than testing the assignment', () => {
      // `=` binds looser than `?:`, but the conditional wrapped the whole tree
      // so `x = true ? 1 : 2` parsed as `(x = true) ? 1 : 2` and stored true
      const context = {}
      expect(inst.eval('x = true ? 1 : 2', context)).toBe(1)
      expect(context).toEqual({})
      expect(inst.eval('x = false ? 1 : 2; x')).toBe(2)
      expect(inst.eval('x = y = true ? 1 : 2; x + y')).toBe(2)
    })
    it('rejects assigning to a member expression', () => {
      // previously this silently created a top-level `b` and left `a.b` alone
      const context = { a: { b: 0 } }
      expect(() => inst.eval('a.b = 5', context)).toThrow(
        /Left side of assignment must be a variable name/
      )
      expect(context).toEqual({ a: { b: 0 } })
    })
    it('still assigns to a bare variable name', () => {
      const context = {}
      expect(inst.eval('a = 5; a + 1', context)).toBe(6)
      expect(context).toEqual({})
    })
  })
  describe('operator precedence', () => {
    it('binds && tighter than ||, as JS and SQL do', () => {
      // both sat at 10 and grouped left to right, so this was (1 || 0) && 0
      expect(inst.eval('1 || 0 && 0')).toBe(1)
      const filter = "type == 'gene' || type == 'mRNA' && score > 5"
      expect(inst.eval(filter, { type: 'gene', score: 1 })).toBe(true)
      expect(inst.eval(filter, { type: 'mRNA', score: 1 })).toBe(false)
      expect(inst.eval('0 && 1 || 1')).toBe(1)
    })
    it('groups a chain of ^ from the right', () => {
      expect(inst.eval('2 ^ 3 ^ 2')).toBe(512)
      expect(inst.eval('(2 ^ 3) ^ 2')).toBe(64)
      expect(inst.eval('(-x) ^ 2 ^ 1', { x: 2 })).toBe(4)
    })
    it('binds % with * and /, as JS and Python do, and ^ tighter', () => {
      // % shared ^'s precedence, above *, so 10 * 3 % 7 was 10 * (3 % 7)
      expect(inst.eval('10 * 3 % 7')).toBe(2)
      expect(inst.eval('10 % 4 * 2')).toBe(4)
      expect(inst.eval('2 % 3 ^ 2')).toBe(2)
      expect(inst.eval('2 ^ 3 % 3')).toBe(2)
    })
    it('still binds a host operator at 15 tighter than both', () => {
      inst.addBinaryOp('&', 15, (a, b) => a & b)
      expect(inst.eval('flags & 2 && flags & 4', { flags: 6 })).toBe(4)
    })
  })
  describe('the ?? operator', () => {
    it('falls back only for null and undefined', () => {
      // || replaced a real 0 score with the fallback
      expect(inst.eval('score || 1', { score: 0 })).toBe(1)
      expect(inst.eval('score ?? 1', { score: 0 })).toBe(0)
      expect(inst.eval('score ?? 1', { score: '' })).toBe('')
      expect(inst.eval('score ?? 1', { score: null })).toBe(1)
      expect(inst.eval('score ?? 1', {})).toBe(1)
      expect(inst.eval('a ?? b ?? 3', {})).toBe(3)
    })
    it('evaluates its right side only when it needs it', () => {
      let calls = 0
      inst.addFunction('fallback', () => ++calls)
      expect(inst.eval('score ?? fallback()', { score: 0 })).toBe(0)
      expect(calls).toBe(0)
      expect(inst.eval('score ?? fallback()', {})).toBe(1)
    })
    it('sits with || in the precedence order, below comparisons', () => {
      expect(inst.eval('(score ?? 0) > 5', { score: 10 })).toBe(true)
      expect(inst.eval('score ?? 0 > 5', { score: 10 })).toBe(10)
      expect(inst.eval('a ?? 1 ? "y" : "n"', {})).toBe('y')
    })
    it('refuses to mix with && or || unless parenthesized, as JS does', () => {
      for (const expr of ['a ?? b || c', 'a || b ?? c', 'a ?? b && c']) {
        expect(() => inst.compile(expr)).toThrow(/Parenthesize \?\?/)
      }
      expect(inst.eval('(a || b) ?? c', { b: 2 })).toBe(2)
      expect(inst.eval('a ?? (b && c)', { b: 2, c: 3 })).toBe(3)
    })
  })
  describe('malformed input', () => {
    it('rejects an empty slot with a syntax error rather than a TypeError', () => {
      for (const expr of ['a[]', '1 + ()', '()', '{a: }', '(', '1; (']) {
        expect(() => inst.compile(expr)).toThrow(/unexpected|Unexpected end/)
      }
    })
    it('rejects an empty argument or element instead of dropping it', () => {
      expect(() => inst.compile('f(1,,2)')).toThrow(/unexpected/)
      expect(() => inst.compile('[1,,2]')).toThrow(/unexpected/)
      expect(() => inst.compile('[,]')).toThrow(/unexpected/)
    })
    it('still accepts a trailing comma', () => {
      inst.addFunction('f', (...args) => args)
      expect(inst.eval('f(1, 2,)')).toEqual([1, 2])
      expect(inst.eval('[1, 2,]')).toEqual([1, 2])
      expect(inst.eval('{a: 1,}')).toEqual({ a: 1 })
    })
    it('rejects an assignment whose target is an operand of another operator', () => {
      // this assigned x and returned 1 + 3
      const context = {}
      expect(() => inst.eval('1 + x = 3', context)).toThrow(
        /Left side of assignment must be a variable name/
      )
      expect(() => inst.eval('!x = 1', context)).toThrow(
        /Left side of assignment must be a variable name/
      )
      expect(context).toEqual({})
    })
    it('keeps a parenthesized assignment out of a following ternary', () => {
      // the ternary reached into the group and wrapped the assigned value
      const context = { a: 0 }
      expect(inst.eval('(x = a) ? "yes" : "no"', context)).toBe('no')
      expect(inst.eval('(x = a) ? "yes" : "no"; x', context)).toBe(0)
    })
    it('reads a property of a parenthesized prefix expression', () => {
      // rejected as a relative path
      inst.addUnaryOp('~', (n) => ({ n }))
      expect(inst.eval('(~a).n', { a: 1 })).toBe(1)
      expect(inst.eval('(-a).b', { a: 1 })).toBeUndefined()
    })
    it('continues a sequence with a group or literal after a ternary', () => {
      expect(inst.eval('a ? 1 : 2; [3]', { a: 1 })).toEqual([3])
      expect(inst.eval('a ? 1 : 2; (3)', { a: 1 })).toBe(3)
      expect(inst.eval('a ? 1 : 2; {b: 3}', { a: 1 })).toEqual({ b: 3 })
    })
    it('names the call when the callee is not a name', () => {
      expect(() => inst.compile('(a)(1)')).toThrow(/must be called by name/)
      expect(() => inst.compile('f(1)(2)')).toThrow(/must be called by name/)
    })
  })
  describe('syntax error positions', () => {
    const offsetOf = (expr) => {
      try {
        inst.compile(expr)
      } catch (err) {
        expect(err).toBeInstanceOf(JexlSyntaxError)
        return err.offset
      }
      throw new Error(`${expr} compiled`)
    }
    it('points at the offending token', () => {
      expect(offsetOf('f(1,,2)')).toBe(4)
      expect(offsetOf('  1 + )')).toBe(6)
      expect(offsetOf('1 + x = 3')).toBe(6)
      expect(offsetOf('.foo')).toBe(0)
    })
    it('points past the end when the expression stops short', () => {
      expect(offsetOf('a ? b')).toBe(5)
    })
    it('points into a template interpolation', () => {
      expect(offsetOf('`ab ${1 + } c`')).toBe(10)
      expect(offsetOf('`x${}`')).toBe(4)
      expect(offsetOf('`\\${1}${ ) }`')).toBe(9)
    })
  })
  describe('template strings', () => {
    it('ignores braces inside string literals in an interpolation', () => {
      expect(inst.eval('`${ "}" }`')).toBe('}')
      expect(inst.eval("`${ '}' }`")).toBe('}')
      expect(inst.eval('`a${ b }c${ "}" }d`', { b: 1 })).toBe('a1c}d')
    })
    it('still balances braces for object literals', () => {
      expect(inst.eval('`${ {a: 1}.a }`')).toBe('1')
    })
    it('still detects a genuinely unclosed interpolation', () => {
      expect(() => inst.eval('`${ "}" `')).toThrow(/Unclosed interpolation/)
    })
  })
})

describe('a bare __proto__', () => {
  it('reads no inherited property, as a.__proto__ does not', () => {
    const jexl = new Jexl()
    expect(jexl.eval('__proto__', {})).toBeUndefined()
    expect(jexl.eval('map([1], x => __proto__)[0]', {})).toBeUndefined()
  })

  it('reads an own property of the context', () => {
    const context = JSON.parse('{"__proto__": 1, "constructor": 2}')
    expect(new Jexl().eval('__proto__ + constructor', context)).toBe(3)
  })

  it('leaves an inherited constructor value readable, as any other name is', () => {
    const context = Object.create({ constructor: 'x' })
    expect(new Jexl().eval('constructor', context)).toBe('x')
  })
})

describe('sort with NaN', () => {
  it('puts NaN last with the missing values', () => {
    const jexl = new Jexl()
    expect(jexl.eval('sort([3, 0 / 0, 1])')).toEqual([1, 3, Number.NaN])
    expect(jexl.eval('sort([3, 0 / 0, 1], x => x)')).toEqual([1, 3, Number.NaN])
  })
})
