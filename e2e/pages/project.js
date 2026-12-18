const { I, filesPage } = inject();

module.exports = {
  verify() {
    filesPage.checkConfig();
    I.seeFile('jest.config.js');
  },
};
