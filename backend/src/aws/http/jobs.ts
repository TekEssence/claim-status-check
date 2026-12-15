import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { CloudWatchLogsClient, GetLogEventsCommand } from "@aws-sdk/client-cloudwatch-logs";
import { WORKFLOW_IDS, type WorkflowId } from "@/backend/src/workflows/types";
import { jsonResponse, parseJsonBody, getAuthUserId, getAuthUserSnapshot, getJobId, createJobId, hasFullWorkflowAccess, type ApiEvent } from "../runtime/http";
import { describeWorkerTask, findWorkerTaskByJobId, runWorkerTask, stopWorkerTask, WorkerTaskLaunchRejectedError } from "../runtime/ecs";
import { buildWorkflowKey, createDownloadUrl, createUploadUrl } from "../runtime/s3";
import { createIehpBundle, createJobArtifactBundle } from "./iehp-bundle";
import { loadIntegratedServiceSnapshot } from "../service/workflow-registry";
import { cancelServiceExecution } from "../service/service-cancellation";
import { finalizeCancelledServiceJob, finalizeStoppedServiceJob, type StoppedWorkerTask } from "../service/service-cancellation-finalizer";
import { isEligibilityServicePortal } from "../service/eligibility-portals";
import {
  appendWorkflowEvent,
  appendWorkflowArtifact,
  cancelUnstartedServiceJob,
  claimWorkflowJobLaunch,
  createWorkflowCommand,
  createWorkflowJob,
  getWorkflowJobForUser,
  getWorkflowJobById,
  getArtifactManifest,
  listArtifactsForJob,
  listArWorkflowOutputJobs,
  listRecentOutputArtifactsForJob,
  listRunningWorkflowJobs,
  listWorkflowJobsForUser,
  listWorkflowEvents,
  requestServiceJobCancellation,
  updateWorkflowJob,
} from "../runtime/workflow-db";

type CreateJobBody = {
  workflowId?: string;
  portalId?: string;
  files?: Array<{ field: string; filename: string; contentType?: string }>;
  formFields?: Record<string, unknown>;
};

const uploadFields = new Set(["claimExcel", "loginExcel", "inputExcel", "credentialExcel", "inputFile", "credentialFile", "referenceExcel", "selectionRulesFile", "claimRows"]);
let s3Client: S3Client | null = null;
let cloudWatchLogsClient: CloudWatchLogsClient | null = null;
const activeJobStatuses = new Set(["preparing", "queued", "starting", "running", "waiting_otp", "cancelling"]);

type WorkflowArtifact = Awaited<ReturnType<typeof listArtifactsForJob>>[number];
type WorkflowListArtifact = Pick<WorkflowArtifact, "id" | "rowIndex" | "artifactType" | "filename" | "mimeType" | "createdAt">;
type WorkflowJobSummarySource = Awaited<ReturnType<typeof listWorkflowJobsForUser>>[number];

function toJobListArtifact(artifact: WorkflowListArtifact) {
  return {
    id: artifact.id,
    rowIndex: artifact.rowIndex,
    artifactType: artifact.artifactType,
    filename: artifact.filename,
    mimeType: artifact.mimeType,
    createdAt: artifact.createdAt,
  };
}

function toJobListSummary(job: WorkflowJobSummarySource, artifacts: ReturnType<typeof toJobListArtifact>[]) {
  const noridian = job.workflowId === "eligibility-verification" && job.portalId === "noridian";
  const metadata = job.metadata as { formFields?: { projectId?: string } } | null;
  return {
    jobId: job.jobId,
    userId: job.userId,
    clientSystem: job.clientSystem,
    clientExecutionId: job.clientExecutionId,
    workflowId: job.workflowId,
    portalId: job.portalId,
    ...(noridian ? { projectId: metadata?.formFields?.projectId === "apex" ? "apex" : "medrevenue" } : {}),
    status: job.status,
    currentCompleted: job.currentCompleted,
    totalRows: job.totalRows,
    claimFileName: job.claimFileName,
    loginFileName: job.loginFileName,
    createdByUserId: job.createdByUserId,
    createdByEmail: job.createdByEmail,
    createdByName: job.createdByName,
    startedAt: job.startedAt,
    errorMessage: job.errorMessage,
    artifactCount: artifacts.length,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt,
    artifacts,
  };
}

function s3(): S3Client {
  if (!s3Client) s3Client = new S3Client({ region: process.env.WORKFLOW_S3_REGION });
  return s3Client;
}

function cloudWatchLogs(): CloudWatchLogsClient {
  if (!cloudWatchLogsClient) cloudWatchLogsClient = new CloudWatchLogsClient({});
  return cloudWatchLogsClient;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} must be configured.`);
  return value;
}

function normalizeWorkflowId(value: string | undefined): WorkflowId {
  return (WORKFLOW_IDS as readonly string[]).includes(value || "") ? value as WorkflowId : "claim-status";
}

function isActiveJobStatus(status: string): boolean {
  return activeJobStatuses.has(status);
}

function optional(name: string): string {
  return process.env[name]?.trim() || "";
}

function parseCloudWatchJobLog(jobId: string, message: string | undefined): string | null {
  const raw = String(message || "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { jobId?: unknown; message?: unknown };
    if (parsed.jobId && parsed.jobId !== jobId) return null;
    return typeof parsed.message === "string" && parsed.message.trim() ? parsed.message.trim() : raw;
  } catch {
    return raw;
  }
}

export async function listCloudWatchJobLogs(
  job: Pick<NonNullable<Awaited<ReturnType<typeof getWorkflowJobById>>>, "jobId" | "ecsTaskArn"> | null,
  client: Pick<CloudWatchLogsClient, "send"> = cloudWatchLogs(),
): Promise<string[]> {
  if (!job?.ecsTaskArn) return [];
  const logGroupName = optional("WORKER_LOG_GROUP");
  if (!logGroupName) return [];
  const taskId = job.ecsTaskArn.split("/").pop();
  const result = await client.send(new GetLogEventsCommand({
    logGroupName,
    logStreamName: `/service/${optional("WORKER_CONTAINER_NAME") || "worker"}/${taskId}`,
    limit: 200,
    startFromHead: false,
  }));
  return (result.events ?? [])
    .sort((left, right) => (left.timestamp ?? 0) - (right.timestamp ?? 0))
    .map((event) => parseCloudWatchJobLog(job.jobId, event.message))
    .filter((line): line is string => Boolean(line));
}

export async function reconcileAwsJobRuntime(job: Awaited<ReturnType<typeof getWorkflowJobForUser>>, stoppedTask?: StoppedWorkerTask) {
  if (!job) return job;
  const integratedResults = job.clientSystem && (job.workflowId === "claim-status"
    || (job.workflowId === "eligibility-verification" && isEligibilityServicePortal(job.portalId)));
  if (stoppedTask?.lastStatus === "STOPPED" && integratedResults) {
    return finalizeStoppedServiceJob(job, stoppedTask);
  }
  const metadata = job.metadata as { serviceCancelledBeforeLaunch?: boolean; serviceCancellationTaskAbsent?: boolean;
    serviceCancellationFinalizedAt?: unknown; serviceTaskFinalizedAt?: unknown; expectedRowCount?: number;
    workerResultState?: { finalized?: boolean; countsVersion?: number } };
  if (job.clientSystem && job.status === "cancelling"
    && (metadata.serviceCancelledBeforeLaunch || metadata.serviceCancellationTaskAbsent) && !job.ecsTaskArn) {
    if (integratedResults) return finalizeCancelledServiceJob(job,
      { kind: metadata.serviceCancelledBeforeLaunch ? "before-launch" : "task-absent" });
    await updateWorkflowJob({ jobId: job.jobId, status: "cancelled" });
    return getWorkflowJobById(job.jobId);
  }
  if (job.clientSystem && job.workflowId === "claim-status" && job.status === "cancelled" && !metadata.serviceCancellationFinalizedAt
    && job.currentCompleted < (metadata.expectedRowCount ?? job.totalRows)) {
    // Legacy CANCELLED already means stop was confirmed (or launch was blocked).
    return finalizeCancelledServiceJob(job, { kind: "already-cancelled" });
  }
  const eligibilityRecovery = integratedResults && job.workflowId === "eligibility-verification" && job.ecsTaskArn
    && !metadata.serviceTaskFinalizedAt && !metadata.serviceCancellationFinalizedAt
    && !(metadata.workerResultState?.finalized && metadata.workerResultState.countsVersion === 1
      && job.currentCompleted === metadata.expectedRowCount);
  if (!isActiveJobStatus(job.status) && !eligibilityRecovery) return job;

  const updatedAtMs = Date.parse(String(job.updatedAt));
  const ageMs = Number.isFinite(updatedAtMs) ? Date.now() - updatedAtMs : 0;
  if (!job.ecsTaskArn && job.status === "starting") {
    const recoveredArn = await findWorkerTaskByJobId(job.jobId).catch(() => null);
    if (recoveredArn) {
      await updateWorkflowJob({ jobId: job.jobId, ecsTaskArn: recoveredArn });
      return reconcileAwsJobRuntime(await getWorkflowJobById(job.jobId));
    }
  }
  if (!job.ecsTaskArn) {
    if (job.clientSystem && (job.metadata as { deadlineStopRequestedAt?: string } | null)?.deadlineStopRequestedAt
      && job.status !== "starting" && job.status !== "cancelling") {
      const message = "Execution deadline exceeded before the worker started.";
      await updateWorkflowJob({ jobId: job.jobId, status: "failed", errorMessage: message });
      return await getWorkflowJobById(job.jobId);
    }
    if ((job.status === "preparing" || job.status === "queued" || job.status === "starting" || job.status === "running") && ageMs > 15 * 60 * 1000) {
      const message = "AWS worker task was not started or no longer exists for this job.";
      await updateWorkflowJob({ jobId: job.jobId, status: "failed", errorMessage: message });
      await appendWorkflowEvent(job.jobId, "failed", { type: "failed", message }).catch(() => {});
      return { ...job, status: "failed", errorMessage: message, finishedAt: new Date().toISOString() };
    }
    return job;
  }

  const task = stoppedTask ?? await describeWorkerTask(job.ecsTaskArn).catch(() => null);
  if (!task) return job;
  if (task.lastStatus === "STOPPED") {
    if (integratedResults && job.status === "cancelling") {
      return finalizeCancelledServiceJob(job, { kind: "stopped", lastStatus: task.lastStatus, taskArn: task.taskArn });
    }
    if (integratedResults) return finalizeStoppedServiceJob(job, task);
    const stoppedReason = task.stoppedReason || task.containers?.find((container) => container.reason)?.reason || "";
    const exitCode = task.containers?.find(container => container.name === (process.env.WORKER_CONTAINER_NAME || "worker"))?.exitCode;
    const deadlineExceeded = Boolean((job.metadata as { deadlineStopRequestedAt?: string } | null)?.deadlineStopRequestedAt);
    let status: "cancelled" | "completed" | "partial_success" | "failed" = job.status === "cancelling" && !deadlineExceeded ? "cancelled" : exitCode === 0 ? "completed" : "failed";
    let outputError = "";
    if (job.clientSystem && status === "cancelled") {
      // The worker may have saved a final partial workbook during its graceful
      // cancellation window. Record it after ECS confirms the worker stopped.
      try {
        const snapshot = await loadIntegratedServiceSnapshot(job, { requireStatusColumns: false });
        if (snapshot.artifact && !snapshot.recorded) {
          await appendWorkflowArtifact({
            jobId: job.jobId, artifactType: "output_snapshot",
            filename: snapshot.artifact.filename, bucket: snapshot.artifact.bucket,
            s3Key: snapshot.artifact.object_key,
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          });
        }
      } catch {
        // Cancellation still completes when the worker produced no valid output.
      }
    }
    if (job.clientSystem && status !== "cancelled") {
      let snapshot: Awaited<ReturnType<typeof loadIntegratedServiceSnapshot>>;
      try {
        snapshot = await loadIntegratedServiceSnapshot(job, { requireStatusColumns: false });
      } catch {
        // Keep the job active until the last S3 object can be read and reconciled.
        return job;
      }
      if (!snapshot.summary || !snapshot.artifact) {
        status = "failed";
        outputError = "Integrated worker stopped without an output workbook.";
      } else if (deadlineExceeded) {
        status = snapshot.summary.counts.success > 0 ? "partial_success" : "failed";
      } else if (snapshot.summary.outcome === "SUCCESS" && exitCode === 0) {
        status = "completed";
      } else if (snapshot.summary.counts.success > 0) {
        status = "partial_success";
      } else {
        status = "failed";
        outputError = "All integrated claim rows failed or remain incomplete.";
      }
      if (snapshot.artifact && !snapshot.recorded) {
        await appendWorkflowArtifact({
          jobId: job.jobId, artifactType: "output_snapshot",
          filename: snapshot.artifact.filename, bucket: snapshot.artifact.bucket,
          s3Key: snapshot.artifact.object_key,
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
      }
    }
    const message = deadlineExceeded ? "Execution deadline exceeded."
      : status === "partial_success" && exitCode !== 0 ? "Worker stopped after producing usable partial output."
        : status === "completed" || status === "partial_success" ? undefined
          : outputError || stoppedReason || `AWS worker task stopped${typeof exitCode === "number" ? ` with exit code ${exitCode}` : ""}.`;
    await updateWorkflowJob({ jobId: job.jobId, status, errorMessage: message });
    await appendWorkflowEvent(job.jobId, status, { type: status, ...(message ? { message } : {}) }).catch(() => {});
    return {
      ...job,
      status,
      errorMessage: message ?? job.errorMessage,
      finishedAt: new Date().toISOString(),
    };
  }

  return job;
}

async function reconcileAwsJobsRuntime<T extends Awaited<ReturnType<typeof listWorkflowJobsForUser>>[number]>(jobs: T[]) {
  return Promise.all(jobs.map((job) => reconcileAwsJobRuntime(job)));
}

export async function createJob(event: ApiEvent) {
  try {
    const user = getAuthUserSnapshot(event);
    const userId = user.userId;
    const body = parseJsonBody<CreateJobBody>(event);
    const workflowId = normalizeWorkflowId(body.workflowId);
    const portalId = body.portalId?.trim() || "iehp";
    const jobId = createJobId();
    const inputBucket = required("WORKFLOW_INPUTS_BUCKET");
    const outputBucket = required("WORKFLOW_OUTPUTS_BUCKET");
    const inputPrefix = `${workflowId}/${new Date().toISOString().slice(0, 10)}/${jobId}/input`;
    const outputPrefix = `${workflowId}/${new Date().toISOString().slice(0, 10)}/${jobId}/output`;
    const uploads: Array<{ field: string; filename: string; key: string; uploadUrl: string }> = [];
    const inputKeys: Record<string, string> = {};

    for (const file of body.files ?? []) {
      if (!uploadFields.has(file.field)) continue;
      const key = buildWorkflowKey({
        workflowId,
        jobId,
        area: "input",
        filename: `${file.field}-${file.filename}`,
      });
      inputKeys[file.field] = key;
      uploads.push({
        field: file.field,
        filename: file.filename,
        key,
        uploadUrl: await createUploadUrl({ bucket: inputBucket, key, contentType: file.contentType }),
      });
    }

    await createWorkflowJob({
      jobId,
      userId,
      workflowId,
      portalId,
      inputBucket,
      outputBucket,
      inputPrefix,
      outputPrefix,
      claimFileName: body.files?.find((file) => file.field === "claimExcel" || file.field === "inputExcel" || file.field === "inputFile" || file.field === "referenceExcel")?.filename,
      loginFileName: body.files?.find((file) => file.field === "loginExcel" || file.field === "credentialExcel" || file.field === "credentialFile")?.filename,
      createdByUserId: user.userId,
      createdByEmail: user.email,
      createdByName: user.name,
      metadata: { inputKeys, formFields: body.formFields ?? {} },
    });
    await appendWorkflowEvent(jobId, "job_created", { type: "job_started", workflowId, portalId });

    return jsonResponse(200, { jobId, uploads });
  } catch (error) {
    return jsonResponse(500, { error: error instanceof Error ? error.message : "Failed to create job." });
  }
}

export async function confirmJob(event: ApiEvent) {
  let jobId = "";
  try {
    const userId = getAuthUserId(event);
    jobId = getJobId(event);
    const job = await getWorkflowJobForUser(jobId, userId);
    if (!job) return jsonResponse(404, { error: "Job not found." });
    const taskArn = await launchQueuedWorkflowJob(jobId, userId);
    return jsonResponse(200, { jobId, taskArn });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to start job.";
    return jsonResponse(message.startsWith("Job is already ") ? 409 : 500, { error: message });
  }
}

export async function launchQueuedWorkflowJob(jobId: string, userId: string): Promise<string> {
  const job = await getWorkflowJobById(jobId);
  if (!job || job.userId !== userId) throw new Error("Job not found.");
  if (!await claimWorkflowJobLaunch(jobId)) throw new Error(`Job is already ${job.status}.`);
  if (job.clientSystem) {
    const claimed = await getWorkflowJobById(jobId);
    if (claimed?.status !== "starting") throw new Error(`Job is already ${claimed?.status ?? "unavailable"}.`);
  }
  const metadata = job.metadata as { inputKeys?: Record<string, string>; formFields?: Record<string, unknown> };
  let taskArn: string;
  try {
    taskArn = await runWorkerTask({
      jobId,
      userId,
      workflowId: job.workflowId,
      portalId: job.portalId,
      inputBucket: job.inputBucket || required("WORKFLOW_INPUTS_BUCKET"),
      outputBucket: job.outputBucket || required("WORKFLOW_OUTPUTS_BUCKET"),
      inputKeys: metadata.inputKeys ?? {},
      formFields: metadata.formFields ?? {},
    });
  } catch (error) {
    const recoveredArn = await findWorkerTaskByJobId(jobId).catch(() => null);
    if (recoveredArn) {
      taskArn = recoveredArn;
    } else {
      const message = error instanceof Error ? error.message : "Failed to launch ECS task.";
      if (error instanceof WorkerTaskLaunchRejectedError) {
        await updateWorkflowJob({ jobId, status: "failed", errorMessage: message }).catch(() => {});
        await appendWorkflowEvent(jobId, "task_start_failed", { type: "failed", message }).catch(() => {});
      } else {
        await appendWorkflowEvent(jobId, "task_start_uncertain", { type: "log", message: "ECS launch response was inconclusive; checking for a task before failing the job." }).catch(() => {});
      }
      throw error;
    }
  }
  await updateWorkflowJob({ jobId, status: "running", ecsTaskArn: taskArn, startedAt: new Date().toISOString() });
  await appendWorkflowEvent(jobId, "task_started", { type: "task_starting", taskArn });
  return taskArn;
}

export async function getJob(event: ApiEvent) {
  try {
    const userId = getAuthUserId(event);
    const jobId = getJobId(event);
    // Display polling reads saved state; ECS-stop handling and the watchdog
    // own recovery, so a refresh never reads or republishes worker files.
    const job = hasFullWorkflowAccess(event) ? await getWorkflowJobById(jobId) : await getWorkflowJobForUser(jobId, userId);
    if (!job) return jsonResponse(404, { error: "Job not found." });
    const events = await listWorkflowEvents(jobId, Number(event.queryStringParameters?.after || 0), event.queryStringParameters?.includeLogs === "true");
    const artifacts = await listArtifactsForJob(jobId);
    const logs = event.queryStringParameters?.includeLogs === "true"
      ? await listCloudWatchJobLogs(job).catch(() => [])
      : undefined;
    return jsonResponse(200, { job, events, artifacts, logs });
  } catch (error) {
    return jsonResponse(500, { error: error instanceof Error ? error.message : "Failed to load job." });
  }
}

export async function listJobs(event: ApiEvent) {
  try {
    const userId = getAuthUserId(event);
    const rawLimit = Number(event.queryStringParameters?.limit || 25);
    const scope = event.queryStringParameters?.scope || "";
    if ((scope === "all-running" || scope === "ar-workflow-outputs") && !hasFullWorkflowAccess(event)) {
      return jsonResponse(403, { error: "Admin or developer access is required." });
    }
    const listedJobs = scope === "all-running"
        ? await listRunningWorkflowJobs(Number.isFinite(rawLimit) ? rawLimit : 50)
        : scope === "ar-workflow-outputs"
          ? await listArWorkflowOutputJobs(Number.isFinite(rawLimit) ? rawLimit : 50)
          : await listWorkflowJobsForUser(userId, Number.isFinite(rawLimit) ? rawLimit : 25);
    // Browsing saved AR files must not recover claims or rewrite job results.
    const jobs = scope === "ar-workflow-outputs" ? listedJobs : await reconcileAwsJobsRuntime(listedJobs);
    const jobsWithArtifacts = await Promise.all(
      jobs.map(async (job) => {
        const outputArtifacts = await listRecentOutputArtifactsForJob(job.jobId).catch(() => []);
        const outputArtifact = outputArtifacts.find((item) => isPreferredOutputArtifact(item.filename, item.mimeType))
          ?? outputArtifacts.find((item) => isDownloadableNonDiagnosticArtifact(item.filename, item.mimeType))
          ?? (job.portalId === "iehp" ? outputArtifacts.find((item) => item.artifactType === "pdf_download") : undefined)
          ?? outputArtifacts[0];
        return toJobListSummary(job, outputArtifact ? [toJobListArtifact(outputArtifact)] : []);
      }),
    );
    return jsonResponse(200, { jobs: jobsWithArtifacts });
  } catch (error) {
    console.error("List workflow jobs failed", {
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      userId: (() => {
        try {
          return getAuthUserId(event);
        } catch {
          return "unknown";
        }
      })(),
    });
    return jsonResponse(500, { error: error instanceof Error ? error.message : "Failed to list jobs." });
  }
}

export async function submitOtp(event: ApiEvent) {
  let jobId = "";
  try {
    const userId = getAuthUserId(event);
    jobId = getJobId(event);
    const job = hasFullWorkflowAccess(event) ? await getWorkflowJobById(jobId) : await getWorkflowJobForUser(jobId, userId);
    if (!job) return jsonResponse(404, { error: "Job not found." });
    const body = parseJsonBody<{ otp?: unknown; value?: unknown; inputName?: unknown }>(event);
    const commandType = typeof body.inputName === "string" && body.inputName.trim()
      ? body.inputName.trim()
      : "otp";
    const inputValue = typeof body.otp === "string" && body.otp.trim()
      ? body.otp.trim()
      : typeof body.value === "string" && body.value.trim()
        ? body.value.trim()
        : "";
    if (!inputValue) return jsonResponse(400, { error: "Missing verification response." });
    await createWorkflowCommand({
      jobId,
      commandType,
      payload: { value: inputValue },
      createdBy: userId,
      ttlMs: 6 * 60 * 1000,
    });
    await appendWorkflowEvent(jobId, "input_submitted", { type: "input_submitted", inputName: commandType });
    return jsonResponse(200, { ok: true });
  } catch (error) {
    console.error("Submit workflow input failed", {
      jobId,
      message: error instanceof Error ? error.message : String(error),
    });
    return jsonResponse(500, { error: error instanceof Error ? error.message : "Failed to submit verification response." });
  }
}

export async function cancelIntegratedWorkflowJob(jobId: string, clientSystem: string, actor: string) {
  return cancelServiceExecution({
    find: async () => {
      const current = await getWorkflowJobById(jobId);
      if (!current || current.clientSystem !== clientSystem) throw new Error("Integrated job not found.");
      return current;
    },
    cancelBeforeLaunch: async (job) => {
      const cancelled = await cancelUnstartedServiceJob(job.jobId, clientSystem);
      if (cancelled) {
        await reconcileAwsJobRuntime(await getWorkflowJobById(job.jobId));
        await appendWorkflowEvent(job.jobId, "cancel_requested", { type: "cancellation_acknowledged" }).catch(() => {});
      }
      return cancelled;
    },
    markCancelling: (job) => requestServiceJobCancellation(job.jobId, clientSystem),
    requestWorkerCancel: async (job) => {
      await createWorkflowCommand({ jobId: job.jobId, commandType: "cancel", createdBy: actor }).catch(() => {});
      await appendWorkflowEvent(job.jobId, "cancel_requested", { type: "cancellation_acknowledged" }).catch(() => {});
    },
    reconcile: reconcileAwsJobRuntime,
  });
}

export async function cancelJob(event: ApiEvent) {
  try {
    const userId = getAuthUserId(event);
    const jobId = getJobId(event);
    const job = hasFullWorkflowAccess(event) ? await getWorkflowJobById(jobId) : await getWorkflowJobForUser(jobId, userId);
    if (!job) return jsonResponse(404, { error: "Job not found." });
    if (job.clientSystem) {
      await cancelIntegratedWorkflowJob(jobId, job.clientSystem, userId);
      return jsonResponse(200, { ok: true });
    }
    await createWorkflowCommand({ jobId, commandType: "cancel", createdBy: userId });
    const hasRunningWorker = Boolean(job.ecsTaskArn) && job.status !== "queued";
    await updateWorkflowJob({ jobId, status: hasRunningWorker ? "cancelling" : "cancelled" });
    await appendWorkflowEvent(jobId, "cancel_requested", { type: "cancellation_acknowledged" });
    return jsonResponse(200, { ok: true });
  } catch (error) {
    return jsonResponse(500, { error: error instanceof Error ? error.message : "Failed to cancel job." });
  }
}

export async function forceStopJob(event: ApiEvent) {
  try {
    const userId = getAuthUserId(event);
    const jobId = getJobId(event);
    const body = parseJsonBody<{ reason?: string }>(event);
    if (!hasFullWorkflowAccess(event)) return jsonResponse(403, { error: "Force stop requires admin or developer access." });
    const job = await getWorkflowJobById(jobId);
    if (!job) return jsonResponse(404, { error: "Job not found." });
    if (job.clientSystem) {
      const result = await cancelIntegratedWorkflowJob(jobId, job.clientSystem, userId);
      if (!result.terminal) {
        const current = await getWorkflowJobById(jobId);
        const taskArn = current?.ecsTaskArn || await findWorkerTaskByJobId(jobId);
        if (taskArn) await stopWorkerTask(taskArn, body.reason || `Force-stopped by ${userId}`);
      }
      return jsonResponse(200, { ok: true });
    }
    if (!job.ecsTaskArn) return jsonResponse(409, { error: "Job does not have an ECS task ARN." });
    const reason = body.reason || `Force-stopped by ${userId}`;
    await stopWorkerTask(job.ecsTaskArn, reason);
    await updateWorkflowJob({ jobId, status: "cancelled" });
    await appendWorkflowEvent(jobId, "force_stopped", { type: "cancellation_acknowledged", initiatedBy: userId, reason });
    return jsonResponse(200, { ok: true });
  } catch (error) {
    return jsonResponse(500, { error: error instanceof Error ? error.message : "Failed to force stop job." });
  }
}

export async function downloadJob(event: ApiEvent) {
  try {
    const userId = getAuthUserId(event);
    const jobId = getJobId(event);
    const job = hasFullWorkflowAccess(event) ? await getWorkflowJobById(jobId) : await getWorkflowJobForUser(jobId, userId);
    if (!job) return jsonResponse(404, { error: "Job not found." });
    const manifest = await getArtifactManifest(jobId);
    if (manifest) {
      const bundle = await createJobArtifactBundle({ jobId, manifest });
      if (!bundle) return jsonResponse(404, { error: "No artifact files are available yet." });
      const downloadUrl = await createDownloadUrl({ bucket: bundle.bucket, key: bundle.s3Key, filename: bundle.filename, contentType: "application/zip" });
      return jsonResponse(200, { filename: bundle.filename, downloadUrl });
    }
    const artifacts = await listArtifactsForJob(jobId);
    if (job.workflowId === "claim-status" && job.portalId === "iehp") {
      const bundle = await createIehpBundle({
        jobId,
        artifacts,
        partial: job.status !== "completed",
      });
      if (!bundle) return jsonResponse(404, { error: "No IEHP output is available yet." });
      const downloadUrl = await createDownloadUrl({ bucket: bundle.bucket, key: bundle.s3Key, filename: bundle.filename, contentType: "application/zip" });
      return jsonResponse(200, { filename: bundle.filename, downloadUrl });
    }
    const paymentEobZip = job.workflowId === "payment-eob-download"
      ? artifacts.find((item) => item.artifactType === "file_download" && isZipArtifact(item.filename, item.mimeType))
      : undefined;
    const artifact = paymentEobZip
      ?? artifacts.find((item) => item.artifactType === "file_download" && isPreferredOutputArtifact(item.filename, item.mimeType))
      ?? artifacts.find((item) => item.artifactType === "output_snapshot" && isPreferredOutputArtifact(item.filename, item.mimeType))
      ?? artifacts.find((item) => item.artifactType === "file_download" && isDownloadableNonDiagnosticArtifact(item.filename, item.mimeType))
      ?? artifacts.find((item) => item.artifactType === "output_snapshot");
    if (!artifact) return jsonResponse(404, { error: "No output is available yet." });
    if (!artifact.bucket) return jsonResponse(500, { error: "Output artifact is missing its S3 bucket." });
    const downloadUrl = await createDownloadUrl({
      bucket: artifact.bucket,
      key: artifact.s3Key,
      filename: artifact.filename,
      contentType: artifact.mimeType,
    });
    return jsonResponse(200, { filename: artifact.filename, downloadUrl });
  } catch (error) {
    return jsonResponse(500, { error: error instanceof Error ? error.message : "Failed to create download URL." });
  }
}

function isZipArtifact(filename: string, mimeType?: string | null): boolean {
  return filename.toLowerCase().endsWith(".zip") || (mimeType || "").toLowerCase() === "application/zip";
}

function isPreferredOutputArtifact(filename: string, mimeType?: string | null): boolean {
  const normalizedFilename = filename.toLowerCase();
  const normalizedMimeType = (mimeType || "").toLowerCase();
  return (
    normalizedFilename.endsWith(".xlsx") ||
    normalizedFilename.endsWith(".xls") ||
    normalizedMimeType.includes("spreadsheet")
  );
}

function isDownloadableNonDiagnosticArtifact(filename: string, mimeType?: string | null): boolean {
  const normalizedFilename = filename.toLowerCase();
  const normalizedMimeType = (mimeType || "").toLowerCase();
  if (normalizedFilename.endsWith(".pdf") || normalizedMimeType === "application/pdf") return false;
  if (normalizedFilename.endsWith(".log") || normalizedFilename.endsWith(".txt") || normalizedMimeType.startsWith("text/")) return false;
  if (normalizedFilename.endsWith(".html") || normalizedMimeType === "text/html") return false;
  return true;
}

export async function putClaimRowsJson(bucket: string, key: string, value: unknown) {
  await s3().send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: JSON.stringify(value),
    ContentType: "application/json",
  }));
}
