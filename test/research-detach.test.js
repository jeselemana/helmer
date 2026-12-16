import test from 'node:test';
import assert from 'node:assert/strict';
import { DistributedResearchService } from '../src/services/ai/distributed-research.js';

test('one local detach preserves the second stream without a Redis echo', async t => {
  const events = [];
  const redis = { isReady: false, publish: async (topic, message) => events.push([topic, JSON.parse(message)]) };
  const service = new DistributedResearchService({ jobStore: null, redis, backgroundExecutionLimiter: {} });
  t.after(() => clearInterval(service.recoveryTimer));
  redis.isReady = true;
  const job = { ownerId: 'owner', status: 'running', foregroundStreams: 0 };
  service.activeJobs.set('job', job);
  assert.ok(service.attachForegroundStream('job', 'owner'));
  assert.ok(service.attachForegroundStream('job', 'owner'));
  assert.equal(job.foregroundStreams, 2);
  assert.equal(service.detachForegroundStream('job', 'owner'), true);
  assert.equal(job.foregroundStreams, 1);
  assert.ok(!job.foregroundDisconnectTimer);
  assert.deepEqual(events, []);
  assert.equal(service.detachForegroundStream('remote', 'owner'), true);
  assert.deepEqual(events, [['helmer:research:fg-stream', { jobId: 'remote', ownerId: 'owner', action: 'detach' }]]);
  assert.equal(job.foregroundStreams, 1);
  redis.isReady = false;
  assert.equal(service.detachForegroundStream('job', 'other'), false);
  assert.equal(job.foregroundStreams, 1);
});
