const { I } = inject();

module.exports = {
  checkConfig() {
    I.amInPath('.');
    I.seeFile('codecept.conf.js');
    I.seeFile('package.json');
  },

  checkFile(name) {
    I.amInPath('.');
    I.seeFile(name);
  },
};
