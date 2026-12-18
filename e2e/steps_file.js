// Custom actor steps: CodeceptJS creates one MetaStep per method and reuses it for every call.
module.exports = function steps() {
  return actor({
    seeProjectFile(name) {
      this.amInPath('.');
      this.seeFile(name);
    },
  });
};
