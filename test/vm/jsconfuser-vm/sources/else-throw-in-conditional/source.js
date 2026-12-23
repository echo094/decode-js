function guarded(a, b) { var log = []; if (a) { if (b) { log.push("inner"); } else { throw new Error("inner"); } } log.push("after"); return log; }
function attempt(a, b) { try { return guarded(a, b); } catch (e) { return e.message; } }
window.TEST_OUTPUT = [attempt(true, true), attempt(false, false), attempt(true, false)];
