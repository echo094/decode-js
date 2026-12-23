function lastInner(n) { var log = [], i = 0, j; while (j = 0, i++ < n) { while (j++ < 2) { log.push(i + ":" + j); } } return log; }
function codeAfterInner(n) { var log = [], i = 0, j; while (j = 0, i++ < n) { while (j++ < 2) { log.push(i + ":" + j); } log.push("x"); } return log; }
window.TEST_OUTPUT = [lastInner(2), codeAfterInner(2)];
