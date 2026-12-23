// The decided-test fold on the slot program's register flags (`foldDecidedTests` on a frame of
// the model): hand-written flattened programs in the fymodule template, each run against its
// original.
import { test, expect } from 'vitest'
import { decoded, decodedFolded } from './slot-program-harness.js'
import { foldDecidedTests } from '../../../src/vm/fymodule/flag-folds/decided-tests.js'

// The fold on one frame, its host the frame's own function, as the stage runs it.
const fold = (functionId, counts) => (model, record) =>
  counts.push(
    foldDecidedTests(
      model,
      record.frames.find(({ id }) => id === functionId).node,
      functionId,
    ),
  )

test('a register flag tested through a copy, and compared behind a reset, is decided on each edge', () => {
  const counts = []
  const code = decodedFolded(
    `!function () {
  var l = [];
  for (l[9] = 0; void 0 !== l[9];) {
    switch (7 & l[9]) {
      case 0: l[0] = 0, l[1] = 0, l[2] = 0, l[9] = 1; break;
      case 1: l[1] && l[0]++, l[1] = 1, l[9] = l[0] < 3 ? 2 : 3; break;
      case 2: l[3] = l[0], l[2] = 0, l[9] = 4; break;
      case 4: l[5] = void 0, l[9] = 1 === l[2] ? 5 : 6; break;
      case 5: l[3]++, l[9] = 6; break;
      case 6: l[2] = 1, l[9] = l[3] < 9 ? 7 : 1; break;
      case 7: l[3] += 2, l[5] = l[3], l[9] = 4; break;
      case 3: l[9] = void 0; break;
    }
  }
  RESULT = [l[0], l[3], l[5]];
}();`,
    fold(0, counts),
  )
  expect(counts[0].decided).toBe(2)
  // Neither flag is read: no first-pass test is left.
  expect(code).not.toMatch(/\? void 0 :|1 ===/)
})

test('a flag tested alone is decided: each loop entry goes past the update', () => {
  const code = decodedFolded(
    `!function () {
  var l = [];
  l[1] = [];
  for (l[9] = 0; void 0 !== l[9];) {
    switch (7 & l[9]) {
      case 0: l[0] = 0, l[2] = 0, l[9] = 1; break;
      case 1: l[9] = l[2] ? 3 : 4; break;
      case 3: l[0]++, l[9] = 4; break;
      case 4: l[2] = 1, l[9] = l[0] < 4 ? 2 : void 0; break;
      case 2: l[1].push(l[0] * 2), l[9] = 1; break;
    }
  }
  RESULT = l[1];
}();`,
    fold(0, []),
  )
  expect(code).not.toMatch(/\? void 0 :/)
  expect(code).toMatch(
    /__recovered_r_0_0 = 0;\s*while \(__recovered_r_0_0 < 4\)/,
  )
})

const islandFlag = (between) => `!function () {
  var l = [];
  l[0] = 0;
  var g = function () { l[0] = 9; };
  var f = function (x) {
    var v = [];
    for (v[9] = 0; void 0 !== v[9];) {
      switch (3 & v[9]) {
        case 0: v[1] = x, l[0] = 27, ${between}v[9] = 1; break;
        case 1: v[9] = 27 === l[0] ? 2 : 3; break;
        case 2: v[2] = "yes", v[9] = void 0; break;
        case 3: v[2] = "no", v[9] = void 0; break;
      }
    }
    return v[2];
  };
  RESULT = [f(1), l[0]];
}();`

test("an enclosing frame's register written just before its test is decided", () => {
  const counts = []
  const code = decodedFolded(islandFlag(''), fold(2, counts))
  expect(counts[0]).toEqual({ decided: 1, kept: 0 })
  expect(code).not.toMatch(/"no"/)
})

test("an enclosing frame's register is kept past a call, which may write it", () => {
  const counts = []
  const code = decodedFolded(islandFlag('g(), '), fold(2, counts))
  expect(counts[0].decided).toBe(0)
  expect(code).toMatch(/"no"/)
})

test('a register a closure captures keeps its test', () => {
  const counts = []
  decodedFolded(
    `!function () {
  var l = [];
  var h = function () { l[2] = 0; };
  for (l[9] = 0; void 0 !== l[9];) {
    switch (3 & l[9]) {
      case 0: l[0] = 0, l[2] = 0, l[9] = 1; break;
      case 1: l[9] = l[2] ? 2 : 3; break;
      case 2: l[0] += 10, l[9] = 3; break;
      case 3: l[2] = 1, h(), l[0]++, l[9] = l[0] < 4 ? 1 : void 0; break;
    }
  }
  RESULT = l[0];
}();`,
    fold(0, counts),
  )
  expect(counts[0].decided).toBe(0)
})

test("the stage folds a frame's host first-pass flag, its head one block, and drops the flag's writes", () => {
  const code = decoded(`!function () {
  var l = [];
  l[0] = [];
  var f = function (n) {
    var v = [], i, F;
    for (v[9] = 0; void 0 !== v[9];) {
      switch (3 & v[9]) {
        case 0: i = 0, F = 0, v[9] = 1; break;
        case 1: F && i++, F = 1, v[9] = i < n ? 2 : 3; break;
        case 2: l[0].push(i), v[9] = 1; break;
        case 3: v[9] = void 0; break;
      }
    }
    return i;
  };
  RESULT = [f(3), l[0]];
}();`)
  expect(code).toMatch(/while \(i < n\) \{/)
  // The frame's `var i, F;` declares F and reads nothing: the writes go.
  expect(code).not.toMatch(/F = |F &&/)
})

test('the stage decides register flags in every frame', () => {
  const code = decoded(`!function () {
  var l = [];
  l[1] = [];
  var loop = function (out) {
    var v = [];
    for (v[9] = 0; void 0 !== v[9];) {
      switch (7 & v[9]) {
        case 0: v[0] = 0, v[2] = 0, v[9] = 1; break;
        case 1: v[9] = v[2] ? 3 : 4; break;
        case 3: v[0]++, v[9] = 4; break;
        case 4: v[2] = 1, v[9] = v[0] < 3 ? 2 : void 0; break;
        case 2: out.push(v[0]), v[9] = 1; break;
      }
    }
  };
  for (l[9] = 0; void 0 !== l[9];) {
    switch (7 & l[9]) {
      case 0: l[0] = 0, l[2] = 0, l[9] = 1; break;
      case 1: l[9] = l[2] ? 3 : 4; break;
      case 3: l[0]++, l[9] = 4; break;
      case 4: l[2] = 1, l[9] = l[0] < 4 ? 2 : void 0; break;
      case 2: loop(l[1]), l[9] = 1; break;
    }
  }
  RESULT = l[1];
}();`)
  expect(code).not.toMatch(/\? void 0 :/)
})

test('a test one edge decides and another keeps is kept on every edge', () => {
  const counts = []
  decodedFolded(
    `!function () {
  var l = [];
  l[1] = [];
  l[7] = 1;
  for (l[9] = 0; void 0 !== l[9];) {
    switch (7 & l[9]) {
      case 0: l[0] = 0, l[2] = 0, l[9] = 1; break;
      case 1: l[9] = l[2] ? 3 : 4; break;
      case 3: l[0]++, l[9] = 4; break;
      case 4: l[2] = l[7], l[9] = l[0] < 4 ? 2 : void 0; break;
      case 2: l[1].push(l[0]), l[9] = 1; break;
    }
  }
  RESULT = l[1];
}();`,
    fold(0, counts),
  )
  // The entry edge carries 0, the back edge a value read from a slot: neither is decided.
  expect(counts[0].decided).toBe(0)
})

test("a search loop whose flag fold moves its update writes the leaving arm's break", () => {
  const code = decoded(`!function () {
  var l = [];
  l[1] = [];
  var f = function (n, want) {
    var v = [], F;
    for (v[9] = 0; void 0 !== v[9];) {
      switch (7 & v[9]) {
        case 0: v[0] = 0, F = 0, v[9] = 1; break;
        case 1: F && v[0]++, F = 1, v[9] = v[0] < n ? 2 : 3; break;
        case 2: v[3] = v[0] % 3 === 1, v[9] = v[3] ? 5 : 1; break;
        case 5: l[1].push(v[0]), v[16] = v[0] === want, v[9] = v[16] ? 6 : 7; break;
        case 6: l[1].push("eq"), v[9] = 3; break;
        case 7: v[9] = 3; break;
        case 3: v[9] = void 0; break;
      }
    }
    return v[0];
  };
  RESULT = [f(9, 4), f(9, 1), f(1, 1), l[1]];
}();`)
  expect(code).not.toMatch(/\? void 0 :/)
})

test("a host flag behind its state's slot resets, cases of their own, is folded at the resets' start", () => {
  const code = decoded(`!function () {
  var l = [];
  l[0] = [];
  var f = function (n) {
    var v = [], i, F, A;
    for (v[9] = 0; void 0 !== v[9];) {
      switch (3 & v[9]) {
        case 0: i = 0, F = 0, v[9] = 1; break;
        case 1: A = void 0, v[4] = void 0, F && i++, F = 1, v[9] = i < n ? 2 : 3; break;
        case 2: v[4] = i * 2, A = v[4] + 1, l[0].push(A), v[9] = 1; break;
        case 3: v[9] = void 0; break;
      }
    }
    return [i, A, v[4]];
  };
  RESULT = [f(3), f(0), l[0]];
}();`)
  // The update runs ahead of the resets on the back edge only: no flag test is left.
  expect(code).not.toMatch(/F &&|\? void 0 :/)
})

const frameFlag = (helper) => `!function () {
  var l = [];
  l[0] = [];
  var f = function (n) {
    var v = [], i, F, g;
    g = ${helper};
    for (v[9] = 0; void 0 !== v[9];) {
      switch (7 & v[9]) {
        case 0: i = 0, F = 0, v[9] = 1; break;
        case 1: v[9] = F ? 2 : 3; break;
        case 2: i++, v[9] = 3; break;
        case 3: F = 1, v[9] = i < n ? 4 : void 0; break;
        case 4: l[0].push(g(i)), v[9] = 1; break;
      }
    }
    return i;
  };
  RESULT = [f(3), l[0]];
}();`

test("a frame's host flag is decided though a nested frame declares the name again", () => {
  const counts = []
  // g holds a slot array: a frame of its own, whose code is no case of f's.
  decodedFolded(
    frameFlag(
      'function (x) { var w = [], F; w[0] = x; F = w[0] + 1; return F; }',
    ),
    fold(1, counts),
  )
  expect(counts[0].decided).toBe(1)
})

test("a frame's host flag is kept where its own case code declares the name again", () => {
  const counts = []
  // g holds no slot: host code, written in f's case, declaring its own F.
  decodedFolded(
    frameFlag('function (x) { var F = x + 1; return F; }'),
    fold(1, counts),
  )
  expect(counts[0]).toEqual({ decided: 0, kept: 1 })
})
