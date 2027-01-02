// Safari knows no file or line of these functions, so only their names can tell where an error comes from.
function reportFailure() {
  return new Error("failed");
}
function runTimers() {
  return reportFailure();
}
/** Calls from outside of every ES module. */
function later(report) {
  setTimeout(function reportLater() { report(); }, 1);
}
module.exports = { reportFailure, runTimers, later };
