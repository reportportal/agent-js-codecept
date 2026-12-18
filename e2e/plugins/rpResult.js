// Writes the agent's `reportportal.result` payload (the finish-launch response,
// where `id` is the launch UUID) to output/rp-result-<E2E_RUN_ID>.json for the specs.
const fs = require('fs');
const path = require('path');

const { event } = codeceptjs;

module.exports = () => {
  event.dispatcher.on('reportportal.result', (result) => {
    const runId = process.env.E2E_RUN_ID || 'manual';
    fs.mkdirSync(global.output_dir, { recursive: true });
    fs.writeFileSync(
      path.join(global.output_dir, `rp-result-${runId}.json`),
      JSON.stringify(result, null, 2),
    );
  });
};
