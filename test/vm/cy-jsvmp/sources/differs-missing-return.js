function seven() {
  return 7
}
function noReturn() {
  seven()
}
function bareReturn() {
  seven()
  return
}
window.TEST_OUTPUT = [noReturn(), bareReturn()]
