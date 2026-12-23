// The slot program's switched loops (`writeSlotProgram`), by the shared state walk with the slot
// sink: hand-written loops in the switch level's shape, each run against its original.
import { test, expect } from 'vitest'
import { decoded, write } from './slot-program-harness.js'

test('a switched loop over slots becomes the code its states run', () => {
  const code = decoded(`!function () {
  var l = [];
  l[0] = 0;
  l[1] = [];
  for (l[2] = 0; void 0 !== l[2];) {
    switch (3 & l[2]) {
      case 0: l[0] = 3; l[2] = 1; break;
      case 1: l[1].push(l[0]), l[0]--, l[2] = l[0] > 0 ? 1 : 2; break;
      case 2: l[3] = l[1].join(","); l[2] = void 0; break;
    }
  }
  RESULT = [l[0], l[1], l[3]];
}();`)
  expect(code).not.toMatch(/switch/)
})

test("a nested frame's switched loop reads the root's slots through its captures", () => {
  decoded(`!function () {
  var l = [];
  l[0] = 10;
  var f = function (n) {
    var v = [];
    for (v[1] = 0; void 0 !== v[1];) {
      switch (1 & v[1]) {
        case 0: v[0] = n + l[0]; l[0]++; v[1] = 1; break;
        case 1: v[2] = v[0] * 2; v[1] = void 0; break;
      }
    }
    return v[2];
  };
  RESULT = [f(1), f(2), l[0]];
}();`)
})

test('a case holding a try and a loop, and a labeled try left by break from a case', () => {
  decoded(`!function () {
  var l = [];
  l[0] = [];
  l: try {
    for (l[1] = 0; void 0 !== l[1];) {
      switch (3 & l[1]) {
        case 0:
          try { l[2] = JSON.parse("{"); } catch (e) { l[0].push("bad"); }
          for (l[3] = 0; l[3] < 2; l[3]++) l[0].push(l[3]);
          l[1] = 1;
          break;
        case 1: l[0].push("left"); break l;
      }
    }
  } catch (e) {
    l[0].push("never");
  }
  RESULT = l[0];
}();`)
})

test('a switched loop whose state is used outside it refuses', () => {
  const { ok, diagnostic } = write(`!function () {
  var l = [];
  for (l[2] = 0; void 0 !== l[2];) {
    switch (1 & l[2]) {
      case 0: l[2] = 1; break;
      case 1: l[2] = void 0; break;
    }
  }
  RESULT = l[2];
}();`)
  expect(ok).toBe(false)
  expect(diagnostic.code).toBe('state-escapes')
})

test("a frame's function in a case is that frame's closure site", () => {
  decoded(`!function () {
  var l = [];
  l[0] = 5;
  for (l[2] = 0; void 0 !== l[2];) {
    switch (1 & l[2]) {
      case 0: l[1] = function (k) { return l[0] * k; }; l[2] = 1; break;
      case 1: var h = l[1]; l[3] = h(2); l[2] = void 0; break;
    }
  }
  var g = l[1];
  RESULT = [l[3], g(3)];
}();`)
})

test("a switched loop in an outer one's case, lowered with each state that reaches it", () => {
  decoded(`!function () {
  var l = [];
  l[0] = [];
  for (l[1] = 0; void 0 !== l[1];) {
    switch (3 & l[1]) {
      case 0: l[3] = 1; l[1] = 1; break;
      case 1:
        for (l[2] = 0; void 0 !== l[2];) {
          switch (1 & l[2]) {
            case 0: l[0].push(l[3]); l[2] = 1; break;
            case 1: l[2] = void 0; break;
          }
        }
        l[3]++;
        l[1] = l[3] > 2 ? 2 : 1;
        break;
      case 2: l[1] = void 0; break;
    }
  }
  RESULT = l[0];
}();`)
})
