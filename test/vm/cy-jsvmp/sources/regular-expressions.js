var word = /a+b/gi
window.TEST_OUTPUT = [word.test('xAAB'), 'a1b2'.replace(/\d/g, '#'), word.flags]
