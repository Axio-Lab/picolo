const { Queue } = require("@forge/events");
const { newId, putItem, getItem } = require("./store");

const queue = new Queue({ key: "picolo-jobs" });

async function startJob(kind, input, accountId, { concurrencyKey, delayInSeconds } = {}) {
  const job = {
    id: newId("job"),
    kind,
    input,
    accountId,
    status: "queued",
    progress: "",
    createdAt: new Date().toISOString(),
  };
  await putItem("job", "site", job, { ttl: { value: 14, unit: "DAYS" } });
  const event = { body: { jobId: job.id } };
  if (concurrencyKey) event.concurrency = { key: concurrencyKey.slice(0, 64), limit: 1 };
  if (delayInSeconds) event.delayInSeconds = delayInSeconds;
  await queue.push(event);
  return { jobId: job.id, status: job.status };
}

async function getJob(jobId) {
  return getItem("job", "site", jobId);
}

async function updateJob(job, patch) {
  Object.assign(job, patch);
  await putItem("job", "site", job, { ttl: { value: 14, unit: "DAYS" } });
  return job;
}

module.exports = { startJob, getJob, updateJob };
