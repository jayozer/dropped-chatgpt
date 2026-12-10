import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { loadLocalEnv } from '../src/config.mjs';
import { initRuns } from '../src/run-store.mjs';
import { importLocalCapture } from '../src/local-capture.mjs';
import { importTastePair } from '../src/taste-review.mjs';

const usage = [
  'Single recording: node scripts/import-capture.mjs --run ID --revision SHA --video FILE.mp4 --receipt FILE.json',
  'Blind replay: node scripts/import-capture.mjs --run ID --baseline BEFORE.mp4 --candidate AFTER.mp4 --receipt PAIR.json',
  'Record the same task and use a neutral task description. Review both clips for visible side labels or scores before importing them.',
  'Pair receipt: {"runId":"ID","baseSha":"BASE_COMMIT","headSha":"TESTED_COMMIT","task":"Shared task","baseline":{"kind":"baseline","sha256":"BEFORE_FILE_SHA256"},"candidate":{"sha256":"AFTER_FILE_SHA256"}}',
  'Use kind "workaround" for an existing workflow. For an independent proof of concept, set baseSha to null and use "workaround".',
].join('\n');

try {
  const { values } = parseArgs({ options:{
    run:{type:'string'}, revision:{type:'string'}, video:{type:'string'}, receipt:{type:'string'},
    baseline:{type:'string'}, candidate:{type:'string'}, help:{type:'boolean'},
  }});
  if (values.help) { console.log(usage); }
  else {
    const paired = Boolean(values.baseline || values.candidate);
    const validFiles = paired ? values.baseline && values.candidate && !values.video && !values.revision
      : values.video && values.revision;
    if (!values.run || !values.receipt || !validFiles) throw new Error(usage);
    const env = loadLocalEnv();
    const db = new DatabaseSync(env.DROPPED_DB_PATH);
    try {
      db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
      initRuns(db);
      const ctx = {db,owner:env.DROPPED_OWNER_ID || 'owner',local:true};
      let result;
      if (paired) {
        result = importTastePair(ctx,{
          runId:values.run,baseline:values.baseline,candidate:values.candidate,receipt:values.receipt,
        });
      } else {
        result = importLocalCapture(ctx,{
          runId:values.run,revision:values.revision,video:values.video,receipt:values.receipt,
        });
      }
      console.log(JSON.stringify({runId:values.run,...result}));
    } finally { db.close(); }
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
