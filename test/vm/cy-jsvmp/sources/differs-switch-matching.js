function pick(v) {
  switch (v) {
    case 1:
      return 'number'
    default:
      return 'default'
    case '2':
      return 'text'
  }
}
window.TEST_OUTPUT = [pick('1'), pick('2')]
