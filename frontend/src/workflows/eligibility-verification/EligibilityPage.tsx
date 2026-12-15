"use client";

import Image from "next/image";
import { motion } from "framer-motion";
import { usePathname, useRouter } from "next/navigation";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Building2,
  FileSpreadsheet,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  Stethoscope,
} from "lucide-react";
import dashboardWelcomeImage from "../../Assets/ChatGPT Image Jul 1, 2026, 10_55_01 AM.png";
import {
  cancelAutomationJob,
  getCurrentAutomationJob,
  startAutomationJob,
  submitAutomationJobInput,
  subscribeToAutomationJob,
} from "../../api/automation-jobs-api";
import {
  getEligibilityPortal,
  getEligibilityPortalsForProject,
  type EligibilityProjectId,
} from "./registry";
import type { ErrorScreenshot, JobProgressValue, ScrapeJobEvent } from "../../types/job";
import { WaystarInputForm } from "./portals/waystar/WaystarInputForm";
import { WaystarResultView } from "./portals/waystar/WaystarResultView";
import { AvailityInputForm } from "./portals/availity/AvailityInputForm";
import { UhcInputForm } from "./portals/uhc/UhcInputForm";
import { getCognitoAccessToken, isCognitoMode, redirectToCognitoLogin, redirectToCognitoLogout, storeCognitoTokenFromHash } from "../../api/cognito-auth";
import { ActiveWorkflowRunsPanel } from "../../components/workflow-runs/ActiveWorkflowRunsPanel";
import { getScrapeJobDownload } from "../../api/scrape-jobs-api";
import { WorkflowOutputsPanel } from "../../components/workflow-runs/WorkflowOutputsPanel";
import { HealthNetInputForm } from "./portals/healthnet/HealthNetInputForm";
import { MediCalInputForm } from "./portals/medi-cal/MediCalInputForm";
import { IehpInputForm } from "./portals/iehp/IehpInputForm";
import { TriZettoInputForm } from "./portals/trizetto/TriZettoInputForm";
import { NoridianInputForm } from "./portals/noridian/NoridianInputForm";
import { ApexNoridianInputForm } from "./portals/noridian/ApexNoridianInputForm";

type AuthUser = {
  username: string;
  email: string;
  mustResetPassword: boolean;
};

type DownloadArtifact = {
  filename: string;
  base64: string;
  mimeType: string;
};

const eligibilityProjects = [
  {
    id: "minimax",
    name: "Minimax",
    description: "Uses all existing group mappings, credentials, and eligibility logic.",
    configured: true,
  },
  {
    id: "medrevenue",
    name: "MedRevenu",
    description: "Runs eligibility verification through the selected MedRevenu portal.",
    configured: true,
  },
  {
    id: "apex",
    name: "Apex",
    description: "Checks Aetna, Humana, Blue Cross Anthem, and Health Net through Availity, plus Medicare through Noridian.",
    configured: true,
  },
] as const;

function downloadBase64File(filename: string, base64: string, mimeType: string): void {
  const binary = window.atob(base64);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function EligibilityPage() {
  const router = useRouter();
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);
  const portal = getEligibilityPortal(segments[1] ?? null);
  const noridianPortal = portal?.id === "noridian";
  const apexPortal = portal?.id === "apex-availity";
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [inputFile, setInputFile] = useState<File | null>(null);
  const [credentialFile, setCredentialFile] = useState<File | null>(null);
  const [selectedProjectId, setProjectId] = useState<EligibilityProjectId>("minimax");
  const noridianProject = noridianPortal ? (selectedProjectId === "apex" ? "apex" : "medrevenue") : undefined;
  const projectId = noridianProject ?? (apexPortal ? "apex" : portal && selectedProjectId === "apex" ? "minimax" : selectedProjectId);
  const projectName = eligibilityProjects.find((project) => project.id === projectId)?.name;
  const [jobId, setJobId] = useState("");
  const [status, setStatus] = useState("");
  const [logs, setLogs] = useState<string[]>([]);
  const [errorScreenshots, setErrorScreenshots] = useState<ErrorScreenshot[]>([]);
  const [downloads, setDownloads] = useState<DownloadArtifact[]>([]);
  const [resultRows, setResultRows] = useState<Array<Record<string, string>>>([]);
  const [progress, setProgress] = useState<JobProgressValue | null>(null);
  const [hasCompleted, setHasCompleted] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [showOutputs, setShowOutputs] = useState(false);
  const [otpRequest, setOtpRequest] = useState<{ inputName: string; label: string; message: string } | null>(null);
  const [otpValue, setOtpValue] = useState("");
  const streamController = useRef<AbortController | null>(null);
  const jobFailed = useRef(false);

  const heading = portal?.name ?? "Eligibility Verification";
  const canStart = Boolean(portal && projectId && inputFile && credentialFile && !isStarting);

  function changeProject(nextProjectId: EligibilityProjectId) {
    if (nextProjectId === projectId || isRunning || (noridianPortal && isStarting)) return;
    setProjectId(nextProjectId);
    setInputFile(null);
    setCredentialFile(null);
    setStatus("");
    setLogs([]);
    setDownloads([]);
    setResultRows([]);
    if (noridianPortal) {
      streamController.current?.abort();
      setJobId("");
      setProgress(null);
      setHasCompleted(false);
      setErrorScreenshots([]);
      setOtpRequest(null);
      setOtpValue("");
    }
    router.replace(`${pathname}?project=${nextProjectId}`, { scroll: false });
  }

  useEffect(() => {
    const requestedProject = new URLSearchParams(window.location.search).get("project");
    if (requestedProject === "minimax" || requestedProject === "medrevenue" || requestedProject === "apex") {
      window.queueMicrotask(() => setProjectId(requestedProject));
    }
    if (isCognitoMode()) {
      const hasToken = storeCognitoTokenFromHash() || Boolean(getCognitoAccessToken());
      if (!hasToken) {
        redirectToCognitoLogin();
        return;
      }
      setUser({
        username: "Cognito user",
        email: "Signed in with Cognito",
        mustResetPassword: false,
      });
      setAuthLoading(false);
      return;
    }

    let active = true;
    fetch("/api/auth/me")
      .then(async (response) => {
        if (!response.ok) throw new Error("Authentication required.");
        return response.json() as Promise<{ user: AuthUser }>;
      })
      .then(({ user: nextUser }) => {
        if (!active) return;
        if (nextUser.mustResetPassword) {
          router.replace("/portal");
          return;
        }
        setUser(nextUser);
      })
      .catch(() => router.replace("/"))
      .finally(() => active && setAuthLoading(false));
    return () => {
      active = false;
      streamController.current?.abort();
    };
  }, [router]);

  const handleEvent = useCallback((event: ScrapeJobEvent) => {
    if (event.type === "log" && event.message) {
      setLogs((current) => [...current, event.message!]);
      setStatus(event.message);
    }
    if (event.type === "progress" && typeof event.completed === "number" && typeof event.total === "number") {
      setProgress({ completed: event.completed, total: event.total, currentRow: event.currentRow, payerName: event.payerName, pendingRetries: event.pendingRetries, stage: event.stage });
    }
    if (event.type === "error_screenshot" && typeof event.image === "string" && event.image) {
      setErrorScreenshots((current) => [...current, { index: typeof event.index === "number" ? event.index : -1, image: event.image! }]);
    }
    if (event.type === "otp_request" && event.inputName) {
      setOtpRequest({ inputName: event.inputName, label: event.label || "Verification code", message: event.message || "Enter the verification code." });
      setStatus(event.message || "Enter the verification code.");
    }
    if ((event.type === "eligibility_availity_result" || event.type === "eligibility_uhc_result" || event.type === "eligibility_waystar_result" || event.type === "eligibility_healthnet_result" || event.type === "eligibility_medical_result" || event.type === "eligibility_iehp_result" || event.type === "eligibility_trizetto_result" || event.type === "eligibility_noridian_result") && event.update) {
      const result = Object.fromEntries(
        Object.entries(event.update).map(([key, value]) => [key, value == null ? "" : String(value)]),
      );
      setResultRows((current) => {
        const rowKey = result.__rowKey || result.Row || result.rowIndex || "";
        if (!rowKey) return [...current, result];
        const existingIndex = current.findIndex((row) => (row.__rowKey || row.Row || row.rowIndex || "") === rowKey);
        if (existingIndex < 0) return [...current, result];
        return current.map((row, index) => index === existingIndex ? result : row);
      });
    }
    if (event.type === "file_download" && event.filename && event.base64) {
      const artifact = {
        filename: event.filename,
        base64: event.base64,
        mimeType: event.mimeType || "application/octet-stream",
      };
      setDownloads((current) => [
        ...current.filter((item) => item.filename !== artifact.filename),
        artifact,
      ]);
      downloadBase64File(artifact.filename, artifact.base64, artifact.mimeType);
      setLogs((current) => [...current, `Downloaded ${event.filename}.`]);
    }
    if (event.type === "error" || event.type === "failed") {
      jobFailed.current = true;
      setStatus(event.message || "Eligibility verification failed.");
      setIsRunning(false);
      setHasCompleted(false);
    }
    if (event.type === "cancelled") {
      jobFailed.current = true;
      setStatus("Eligibility verification was cancelled.");
      setIsRunning(false);
    }
    if (event.type === "done") {
      streamController.current?.abort();
      setIsRunning(false);
      setOtpRequest(null);
      if (!jobFailed.current) {
        setHasCompleted(true);
        setStatus("Eligibility verification completed.");
      }
    }
  }, []);

  const connect = useCallback((nextJobId: string) => {
    streamController.current?.abort();
    const controller = new AbortController();
    streamController.current = controller;
    void subscribeToAutomationJob({
      jobId: nextJobId,
      signal: controller.signal,
      onEvent: handleEvent,
      onError: () => setStatus("Connection interrupted. Reconnecting..."),
    });
  }, [handleEvent]);

  useEffect(() => {
    if (!user || !portal) return;
    let current = true;
    void getCurrentAutomationJob({ workflowId: "eligibility-verification", portalId: portal.id, projectId: noridianProject }).then((job) => {
      if (!current || !job) return;
      const activeProjectId = job.metadata?.projectId;
      if (activeProjectId === "minimax" || activeProjectId === "medrevenue" || activeProjectId === "apex") {
        setProjectId(activeProjectId);
      }
      setJobId(job.jobId);
      setLogs(job.logs.map((log) => log.message));
      setProgress({ completed: job.currentCompleted, total: job.totalItems });
      setHasCompleted(job.status === "completed");
      setStatus("Reconnected to the active eligibility run.");
      const active = job.status === "running" || (noridianProject === "apex" && (job.status === "queued" || job.status === "waiting_otp"));
      setIsRunning(active);
      if (active) connect(job.jobId);
    }).catch(() => {});
    return () => { current = false; };
  }, [user, portal, connect, noridianProject]);

  async function start(event: FormEvent) {
    event.preventDefault();
    if (!portal || !inputFile || !credentialFile || isStarting) return;
    setIsStarting(true);
    try {
      const formData = new FormData();
      formData.append("workflowId", "eligibility-verification");
      formData.append("portalId", portal.id);
      formData.append("projectId", projectId);
      if (portal.id === "uhc") formData.append("payerId", "uhc-wellmed");
      formData.append("inputFile", inputFile);
      formData.append("credentialFile", credentialFile);
      const nextJobId = await startAutomationJob(formData);
      setLogs([]);
      setErrorScreenshots([]);
      setDownloads([]);
      setResultRows([]);
      setProgress(null);
      setHasCompleted(false);
      jobFailed.current = false;
      setStatus("Starting eligibility verification...");
      setIsRunning(true);
      setJobId(nextJobId);
      setInputFile(null);
      setCredentialFile(null);
      connect(nextJobId);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Unable to start eligibility verification.");
    } finally {
      setIsStarting(false);
    }
  }

  async function cancel() {
    if (!jobId) return;
    try {
      await cancelAutomationJob(jobId);
      setStatus("Cancellation requested. Finalizing and downloading the partial workbook...");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Unable to cancel.");
    }
  }

  async function downloadSavedOutput() {
    if (!jobId) return;
    try {
      const output = await getScrapeJobDownload(jobId);
      const anchor = document.createElement("a");
      anchor.href = output.downloadUrl;
      anchor.download = output.filename;
      anchor.click();
      if (output.downloadUrl.startsWith("blob:")) window.setTimeout(() => URL.revokeObjectURL(output.downloadUrl), 1000);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "No partial workbook is available yet.");
    }
  }

  async function submitOtp() {
    if (!jobId || !otpRequest || !otpValue.trim()) return;
    try {
      await submitAutomationJobInput({ jobId, inputName: otpRequest.inputName, value: otpValue.trim() });
      setOtpRequest(null);
      setOtpValue("");
      setStatus(portal?.id === "healthnet" ? "Health Net verification code submitted." : portal?.id === "trizetto" ? "TriZetto verification code submitted." : "Noridian verification code submitted.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Unable to submit the verification code.");
    }
  }

  async function logout() {
    if (isCognitoMode()) {
      redirectToCognitoLogout();
      return;
    }
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/");
  }

  if (authLoading || !user) {
    return <main className="flex min-h-screen items-center justify-center bg-[radial-gradient(circle_at_top_left,_rgba(255,255,255,0.98)_0%,_rgba(240,246,255,0.98)_44%,_rgba(227,238,255,0.95)_100%)]"><LoaderCircle className="h-7 w-7 animate-spin text-blue-600" /></main>;
  }

  const workflowStepIndex = hasCompleted ? 5 : isRunning ? 4 : inputFile && credentialFile ? 3 : credentialFile ? 2 : 1;
  const workflowSteps = ["Select Project", "Upload Login File", "Upload Eligibility File", "Validate Files", "Processing", "Completed"];

  return (
    <main className="min-h-screen bg-[radial-gradient(circle_at_top_left,_rgba(255,255,255,0.98)_0%,_rgba(240,246,255,0.98)_44%,_rgba(227,238,255,0.95)_100%)] text-slate-900">
      <nav className="relative z-30 border-b border-sky-100/80 bg-white/80 px-4 py-4 shadow-[0_10px_35px_rgba(148,163,184,0.12)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
          <button type="button" onClick={() => router.push(`/eligibility?project=${projectId}`)} className="flex items-center gap-3 text-left">
            <span className="relative flex h-14 w-14 items-center justify-center overflow-hidden rounded-[1.15rem] border border-sky-200 bg-white shadow-[0_18px_36px_rgba(37,99,235,0.2)]">
              <Image src="/opus-logo-2.jpg" alt="OPUS logo" fill className="object-contain p-1" />
            </span>
            <span>
              <span className="block text-lg font-semibold tracking-[-0.03em] text-slate-950">Eligibility Verification Portal</span>
              <span className="block text-xs text-slate-500">Multi-payer workspace | Signed in as {user.email || user.username}</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => router.push(portal ? `/eligibility?project=${projectId}` : "/portal")}
            className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
        </div>
      </nav>

      <div className="mx-auto w-full max-w-[96rem] px-3 py-8 sm:px-4 xl:px-5">
        <div className="grid gap-5 xl:grid-cols-[280px_minmax(0,1fr)] 2xl:grid-cols-[300px_minmax(0,1fr)]">
          <aside className="hidden rounded-[2rem] border border-sky-100 bg-white/82 p-4 shadow-[0_18px_60px_rgba(148,163,184,0.14)] backdrop-blur-xl xl:flex xl:min-h-[calc(100vh-10rem)] xl:flex-col 2xl:p-5">
            <div className="flex items-center gap-3 rounded-[1.4rem] bg-[linear-gradient(135deg,rgba(239,246,255,0.98)_0%,rgba(219,234,254,0.82)_100%)] p-4">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[linear-gradient(135deg,#1473ff_0%,#2563eb_60%,#183db9_100%)] text-white shadow-[0_16px_34px_rgba(37,99,235,0.22)]">
                <Stethoscope className="h-5 w-5" strokeWidth={2.1} />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-950">Eligibility Portal</p>
                <p className="text-xs text-slate-500">Healthcare Automation Platform</p>
              </div>
            </div>
            <div className="mt-6 space-y-1.5">
              <button type="button" onClick={() => { setShowOutputs(false); router.push("/portal"); }} className={`flex w-full items-center gap-3 rounded-[1rem] px-3 py-2.5 text-left text-sm font-medium ${showOutputs ? "text-slate-600 hover:bg-sky-50" : "bg-[linear-gradient(90deg,rgba(37,99,235,0.12)_0%,rgba(37,99,235,0.04)_100%)] text-blue-700"}`}>
                <LayoutDashboard className="h-4 w-4" /> Dashboard
              </button>
              <button type="button" onClick={() => setShowOutputs((current) => !current)} className={`flex w-full items-center gap-3 rounded-[1rem] px-3 py-2.5 text-left text-sm font-medium transition ${showOutputs ? "bg-emerald-50 text-emerald-700" : "text-slate-600 hover:bg-sky-50 hover:text-slate-900"}`}>
                <FileSpreadsheet className="h-4 w-4" /> Outputs
              </button>
              {portal && (
                <button type="button" disabled={isRunning} onClick={() => router.push(`/eligibility?project=${projectId}`)} className="flex w-full items-center gap-3 rounded-[1rem] px-3 py-2.5 text-left text-sm font-medium text-slate-600 transition hover:bg-sky-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:text-slate-400">
                  <Activity className="h-4 w-4" /> Change Portal
                </button>
              )}
              <button type="button" disabled={isRunning} onClick={logout} className="flex w-full items-center gap-3 rounded-[1rem] px-3 py-2.5 text-left text-sm font-medium text-slate-600 transition hover:bg-sky-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:text-slate-400">
                <LogOut className="h-4 w-4" /> Logout
              </button>
            </div>
          </aside>

          <section className="min-w-0">
            {showOutputs ? <WorkflowOutputsPanel workflowId="eligibility-verification" title="Eligibility Verification outputs" /> : !portal ? (
              <>
                <div className="rounded-[1.7rem] border border-sky-100 bg-white/88 p-6 shadow-[0_16px_38px_rgba(148,163,184,0.12)]">
                  <p className="text-[0.7rem] font-semibold uppercase tracking-[0.22em] text-sky-600">Project Selection</p>
                  <h1 className="mt-3 text-[1.9rem] font-semibold tracking-[-0.05em] text-slate-950">Eligibility Verification</h1>
                  <p className="mt-2 text-sm text-slate-600">Choose a project, then open one of the portals available under that project.</p>
                  <div className="mt-6 rounded-[1.2rem] border border-sky-100 bg-white/90 p-4">
                    <p className="text-sm font-semibold text-slate-900">Select Project</p>
                    <div className="mt-3 grid gap-3 md:grid-cols-2">
                      {eligibilityProjects.map((project) => {
                        const selected = projectId === project.id;
                        return (
                          <button
                            key={project.id}
                            type="button"
                            onClick={() => changeProject(project.id)}
                            className={`rounded-[1rem] border px-4 py-3 text-left transition ${selected ? "border-blue-400 bg-blue-50 text-blue-950 shadow-[0_12px_24px_rgba(37,99,235,0.12)]" : "border-sky-100 bg-slate-50/70 text-slate-700 hover:border-blue-200 hover:bg-blue-50/60"}`}
                          >
                            <span className="block text-sm font-semibold">{project.name}</span>
                            <span className="mt-1 block text-xs leading-5 text-slate-500">{project.description}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="mt-6 flex items-end justify-between gap-4">
                    <div>
                      <p className="text-[0.7rem] font-semibold uppercase tracking-[0.22em] text-sky-600">Portal Selection</p>
                      <h2 className="mt-2 text-xl font-semibold text-slate-950">{projectName} portals</h2>
                    </div>
                    <span className="rounded-full bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700">Project: {projectName}</span>
                  </div>
                  <div className="mt-6 grid gap-4 md:grid-cols-2">
                    {getEligibilityPortalsForProject(projectId).map((item) => (
                      <button key={item.id} onClick={() => router.push(`/eligibility/${item.id}?project=${projectId}`)} className="rounded-[1.4rem] border border-sky-100 bg-white p-5 text-left shadow-[0_14px_30px_rgba(148,163,184,0.1)] transition hover:-translate-y-0.5 hover:border-blue-300">
                        <div className="flex items-center justify-between">
                          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-50 text-blue-700"><Building2 className="h-5 w-5" /></span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-1 text-[0.65rem] font-semibold text-emerald-600"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />Ready</span>
                        </div>
                        <h2 className="mt-4 font-semibold text-slate-950">{item.name}</h2>
                        <p className="mt-2 text-sm text-slate-600">{item.description}</p>
                        <span className="mt-4 inline-flex w-full items-center justify-center rounded-[0.9rem] bg-[linear-gradient(90deg,#1f8bff_0%,#2563eb_44%,#2347ef_100%)] px-3 py-2.5 text-sm font-medium text-white shadow-[0_14px_26px_rgba(37,99,235,0.22)]">Open Portal &rarr;</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <>
                <motion.div initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45 }} className="relative overflow-hidden rounded-[1.6rem] border border-sky-100 bg-[linear-gradient(135deg,rgba(239,246,255,0.96)_0%,rgba(221,235,255,0.84)_55%,rgba(255,255,255,0.96)_100%)] p-5 shadow-[0_18px_40px_rgba(148,163,184,0.12)]">
                  <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-center">
                    <div className="max-w-xl">
                      <div className="flex items-center gap-3">
                        <span className="flex h-12 w-12 items-center justify-center rounded-[1rem] bg-blue-50 text-sm font-semibold text-blue-700 shadow-inner">{noridianPortal ? "NMP" : portal.id === "availity" || apexPortal ? "AV" : portal.id === "uhc" ? "UHC" : "WS"}</span>
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[0.72rem] font-semibold text-emerald-600"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />Ready</span>
                      </div>
                      <h1 className="mt-4 text-[1.8rem] font-semibold tracking-[-0.05em] text-slate-950">{heading}</h1>
                      <p className="mt-2 text-sm text-slate-600">{portal.description}</p>
                    </div>
                    <div className="relative hidden h-[12rem] overflow-hidden rounded-[1.2rem] border border-sky-100/80 bg-white/55 shadow-[0_14px_28px_rgba(59,130,246,0.1)] lg:block">
                      <Image src={dashboardWelcomeImage} alt="Healthcare workflow illustration" fill className="scale-[0.92] object-cover object-center" />
                    </div>
                  </div>
                </motion.div>

                <ActiveWorkflowRunsPanel currentWorkflowId="eligibility-verification" currentPortalId={portal.id} scopeToCurrentPortal={noridianPortal} />

                <div className="mt-5 rounded-[1.5rem] border border-sky-100 bg-white/88 p-5 shadow-[0_16px_34px_rgba(148,163,184,0.1)]">
                  <div className="flex flex-wrap items-center gap-3 md:flex-nowrap">
                    {workflowSteps.map((step, index) => {
                      const active = index === workflowStepIndex;
                      const complete = index < workflowStepIndex;
                      return <div key={step} className="flex min-w-0 flex-1 items-center gap-3">
                        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${complete ? "bg-emerald-100 text-emerald-700" : active ? "bg-[linear-gradient(135deg,#2563eb_0%,#3b82f6_100%)] text-white shadow-[0_12px_24px_rgba(37,99,235,0.24)]" : "bg-sky-50 text-slate-500"}`}>{index + 1}</div>
                        <p className={`truncate text-sm font-medium ${active || complete ? "text-slate-900" : "text-slate-500"}`}>{step}</p>
                        {index < workflowSteps.length - 1 && <div className={`hidden h-px flex-1 md:block ${complete ? "bg-emerald-300" : "bg-sky-100"}`} />}
                      </div>;
                    })}
                  </div>
                </div>

                <div className="mt-5 rounded-[1.7rem] border border-sky-100 bg-white/92 p-5 shadow-[0_16px_38px_rgba(148,163,184,0.12)]">
                  <p className="mb-5 text-[0.7rem] font-semibold uppercase tracking-[0.22em] text-sky-600">Portal Workflow</p>
                  <div className="mb-5 rounded-[1.2rem] border border-sky-100 bg-white/90 p-4">
                    <p className="text-sm font-semibold text-slate-900">Select Project</p>
                    <div className="mt-3 grid gap-3 md:grid-cols-2">
                      {eligibilityProjects.filter((project) => noridianPortal
                        ? (portal.projects as readonly string[]).includes(project.id)
                        : apexPortal === (project.id === "apex")).map((project) => {
                        const selected = projectId === project.id;
                        return (
                          <button
                            key={project.id}
                            type="button"
                            disabled={isRunning || (noridianPortal && isStarting) || !project.configured}
                            onClick={() => changeProject(project.id)}
                            className={`rounded-[1rem] border px-4 py-3 text-left transition ${selected ? "border-blue-400 bg-blue-50 text-blue-950 shadow-[0_12px_24px_rgba(37,99,235,0.12)]" : "border-sky-100 bg-slate-50/70 text-slate-700 hover:border-blue-200 hover:bg-blue-50/60"} disabled:cursor-not-allowed disabled:opacity-70`}
                          >
                            <span className="block text-sm font-semibold">{project.name}</span>
                            <span className="mt-1 block text-xs leading-5 text-slate-500">{project.description}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  {noridianProject === "apex" ? (
                    <ApexNoridianInputForm inputFile={inputFile} credentialFile={credentialFile} isRunning={isStarting} canStart={canStart} onInputFileChange={setInputFile} onCredentialFileChange={setCredentialFile} onSubmit={start} onCancel={cancel} />
                  ) : portal.id === "medical" ? <MediCalInputForm inputFile={inputFile} credentialFile={credentialFile} isRunning={isStarting} canStart={canStart && projectId === "medrevenue"} onInputFileChange={setInputFile} onCredentialFileChange={setCredentialFile} onSubmit={start} onCancel={cancel} /> : portal.id === "healthnet" ? <HealthNetInputForm inputFile={inputFile} credentialFile={credentialFile} isRunning={isStarting} canStart={canStart && projectId === "medrevenue"} onInputFileChange={setInputFile} onCredentialFileChange={setCredentialFile} onSubmit={start} onCancel={cancel} /> : portal.id === "iehp" ? <IehpInputForm inputFile={inputFile} credentialFile={credentialFile} isRunning={isStarting} canStart={canStart && projectId === "medrevenue"} onInputFileChange={setInputFile} onCredentialFileChange={setCredentialFile} onSubmit={start} onCancel={cancel} /> : portal.id === "trizetto" ? <TriZettoInputForm inputFile={inputFile} credentialFile={credentialFile} isRunning={isStarting} canStart={canStart && projectId === "medrevenue"} onInputFileChange={setInputFile} onCredentialFileChange={setCredentialFile} onSubmit={start} onCancel={cancel} /> : portal.id === "noridian" ? <NoridianInputForm inputFile={inputFile} credentialFile={credentialFile} isRunning={isStarting} canStart={canStart && projectId === "medrevenue"} onInputFileChange={setInputFile} onCredentialFileChange={setCredentialFile} onSubmit={start} onCancel={cancel} /> : portal.id === "uhc" ? <UhcInputForm inputFile={inputFile} credentialFile={credentialFile} isRunning={isStarting} canStart={canStart && projectId === "minimax"} onInputFileChange={setInputFile} onCredentialFileChange={setCredentialFile} onSubmit={start} onCancel={cancel} /> : (portal.id === "availity" || apexPortal) ? <AvailityInputForm projectId={projectId} inputFile={inputFile} credentialFile={credentialFile} isRunning={isStarting} canStart={canStart} onInputFileChange={setInputFile} onCredentialFileChange={setCredentialFile} onSubmit={start} onCancel={cancel} /> : <WaystarInputForm inputFile={inputFile} credentialFile={credentialFile} isRunning={isStarting} canStart={canStart} onInputFileChange={setInputFile} onCredentialFileChange={setCredentialFile} onSubmit={start} onCancel={cancel} />}
                </div>
                {isRunning && jobId ? <button type="button" onClick={() => void cancel()} className="mt-3 rounded-xl border border-red-200 bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50">Cancel current run</button> : null}
                {otpRequest ? <div className="mt-5 rounded-[1.4rem] border border-amber-200 bg-amber-50 p-5"><p className="font-semibold text-slate-950">{otpRequest.label}</p><p className="mt-1 text-sm text-slate-600">{otpRequest.message}</p><div className="mt-3 flex gap-3"><input value={otpValue} onChange={(event) => setOtpValue(event.target.value)} className="min-w-0 flex-1 rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm" placeholder="Enter code" /><button type="button" onClick={submitOtp} disabled={!otpValue.trim()} className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Submit code</button></div></div> : null}
                <div className="mt-5"><WaystarResultView isWaystar={portal.id === "waystar"} isRunning={isRunning} hasCompleted={hasCompleted} status={status} logs={logs} errorScreenshots={errorScreenshots} progress={progress} downloads={downloads} resultRows={resultRows} onDownload={downloadBase64File} onDownloadSaved={jobId && (progress?.completed || hasCompleted) ? downloadSavedOutput : undefined} /></div>
              </>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
