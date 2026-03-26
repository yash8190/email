import React, { useState, useCallback } from "react";
import { useParams, Link } from "wouter";
import { useGetBulkJob } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Download, ArrowLeft, Loader2, Search, ChevronLeft, ChevronRight, AlertCircle, RotateCcw } from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import { cn } from "@/lib/utils";
import Papa from "papaparse";
import { format, parseISO } from "date-fns";

const PAGE_SIZE = 100;

type StatusFilter = "all" | "safe" | "invalid" | "risky" | "unknown";

interface EmailResult {
  email: string;
  is_reachable: string;
  misc?: { is_disposable: boolean; is_role_account: boolean };
  mx?: { accepts_mail: boolean; records: string[] };
  smtp?: { can_connect_smtp: boolean; has_full_inbox: boolean; is_catch_all: boolean; is_deliverable: boolean; is_disabled: boolean };
  syntax?: { is_valid_syntax: boolean; domain: string; username: string };
}

async function fetchResults(jobId: string, status?: string, page = 1, limit = PAGE_SIZE): Promise<EmailResult[]> {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (status && status !== "all") params.set("status", status);
  const res = await fetch(`/api/v1/bulk/${jobId}/results?${params}`);
  if (!res.ok) throw new Error("Failed to fetch results");
  return res.json();
}

export default function JobDetail() {
  const params = useParams();
  const jobId = params.id as string;

  const queryClient = useQueryClient();
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<EmailResult[]>([]);
  const [isResultsLoading, setIsResultsLoading] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const [resumeMessage, setResumeMessage] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  const handleResume = async () => {
    setIsResuming(true);
    setResumeMessage(null);
    try {
      const res = await fetch(`/api/v1/bulk/${jobId}/resume`, { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        setResumeMessage(data.message ?? "Job resumed.");
        queryClient.invalidateQueries({ queryKey: ["getBulkJob", jobId] });
      } else {
        setResumeMessage(data.error ?? "Failed to resume job.");
      }
    } catch {
      setResumeMessage("Network error — could not resume job.");
    } finally {
      setIsResuming(false);
    }
  };

  const { data: job, isLoading: isJobLoading } = useGetBulkJob(jobId, {
    query: {
      refetchInterval: (query) => {
        const status = query.state.data?.status;
        if (status === "pending" || status === "running") return 2000;
        return false;
      },
      onSuccess: (data: any) => {
        if (data?.status === "completed" && results.length === 0) {
          loadPage(1, statusFilter);
        }
      },
    },
  });

  const isCompleted = job?.status === "completed";

  const loadPage = useCallback(async (targetPage: number, filter: StatusFilter) => {
    setIsResultsLoading(true);
    try {
      const data = await fetchResults(jobId, filter === "all" ? undefined : filter, targetPage, PAGE_SIZE);
      setResults(data);
      setHasMore(data.length === PAGE_SIZE);
      setPage(targetPage);
    } catch (err) {
      console.error(err);
    } finally {
      setIsResultsLoading(false);
    }
  }, [jobId]);

  React.useEffect(() => {
    if (isCompleted) {
      loadPage(1, statusFilter);
    }
  }, [isCompleted]);

  const handleFilterChange = (newFilter: StatusFilter) => {
    setStatusFilter(newFilter);
    setSearchTerm("");
    loadPage(1, newFilter);
  };

  const handleDownloadCsv = async () => {
    setIsDownloading(true);
    try {
      // Fetch ALL matching records (up to 10k) with the current filter
      const allResults = await fetchResults(
        jobId,
        statusFilter === "all" ? undefined : statusFilter,
        1,
        10000
      );

      const csvData = allResults.map((r) => ({
        Email: r.email,
        Status: r.is_reachable,
        "Valid Syntax": r.syntax?.is_valid_syntax ? "Yes" : "No",
        "MX Accepts Mail": r.mx?.accepts_mail ? "Yes" : "No",
        "SMTP Deliverable": r.smtp?.is_deliverable ? "Yes" : "No",
        "Disposable": r.misc?.is_disposable ? "Yes" : "No",
        "Role Account": r.misc?.is_role_account ? "Yes" : "No",
        Domain: r.syntax?.domain ?? "",
      }));

      const csv = Papa.unparse(csvData);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      const filterLabel = statusFilter === "all" ? "all" : statusFilter;
      link.setAttribute("download", `${filterLabel}-emails-${jobId.slice(0, 8)}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("Download failed", err);
    } finally {
      setIsDownloading(false);
    }
  };

  const filteredResults = results.filter((r) =>
    r.email.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const progress = job && job.total > 0 ? Math.round((job.processed / job.total) * 100) : 0;

  if (isJobLoading && !job) {
    return (
      <div className="h-[60vh] flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!job) {
    return (
      <div className="text-center py-20">
        <p className="text-xl text-muted-foreground">Job not found.</p>
        <Link href="/jobs" className="text-primary hover:underline mt-4 inline-block">
          Return to history
        </Link>
      </div>
    );
  }

  const downloadLabel = (() => {
    if (isDownloading) return "Downloading…";
    if (statusFilter === "all") return "Download All CSV";
    return `Download ${statusFilter.charAt(0).toUpperCase() + statusFilter.slice(1)} Only`;
  })();

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Link href="/jobs" className="p-2 bg-card border rounded-full hover:bg-muted transition-colors">
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-3">
            Job Details
            <span className="text-sm font-mono font-normal text-muted-foreground bg-muted px-2 py-1 rounded">
              {job.id.slice(0, 8)}…
            </span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Created {format(parseISO(job.created_at), "MMM d, yyyy 'at' HH:mm")} · {job.total.toLocaleString()} emails
          </p>
        </div>
      </div>

      {/* Progress Card */}
      <div className="bg-card border rounded-2xl p-6 shadow-sm relative overflow-hidden">
        {(job.status === "running" || job.status === "pending") && (
          <div className="absolute top-0 left-0 w-full h-1 bg-primary/20">
            <div className="h-full bg-primary transition-all duration-500" style={{ width: `${progress}%` }} />
          </div>
        )}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-1">
            <p className="text-sm font-medium text-muted-foreground uppercase tracking-wider">Status</p>
            <div className="flex items-center gap-3">
              <div className={cn(
                "w-3 h-3 rounded-full",
                job.status === "completed" ? "bg-green-500" :
                job.status === "failed" ? "bg-destructive" :
                "bg-primary animate-pulse"
              )} />
              <span className="text-2xl font-bold capitalize">{job.status}</span>
            </div>
          </div>
          <div className="flex-1 max-w-md w-full">
            <div className="flex justify-between text-sm mb-2">
              <span className="font-medium">Progress</span>
              <span className="text-muted-foreground">
                {job.processed.toLocaleString()} / {job.total.toLocaleString()} emails ({progress}%)
              </span>
            </div>
            <div className="h-3 w-full bg-muted rounded-full overflow-hidden">
              <div
                className={cn(
                  "h-full rounded-full transition-all duration-500",
                  job.status === "completed" ? "bg-green-500" : "bg-primary"
                )}
                style={{ width: `${Math.max(2, progress)}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Results Section */}
      {isCompleted && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <h2 className="text-xl font-bold">Results</h2>
            <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
              {/* Search */}
              <div className="relative flex-1 sm:flex-initial">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  placeholder="Search emails…"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full sm:w-56 pl-9 pr-4 py-2 bg-card border rounded-lg text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                />
              </div>

              {/* Status filter */}
              <select
                value={statusFilter}
                onChange={(e) => handleFilterChange(e.target.value as StatusFilter)}
                className="bg-card border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-primary"
              >
                <option value="all">All Statuses</option>
                <option value="safe">Safe Only</option>
                <option value="invalid">Invalid Only</option>
                <option value="risky">Risky Only</option>
                <option value="unknown">Unknown Only</option>
              </select>

              {/* Download — only downloads what the current filter selects */}
              <button
                onClick={handleDownloadCsv}
                disabled={isDownloading || results.length === 0}
                className={cn(
                  "flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50",
                  statusFilter === "safe"
                    ? "bg-green-600 hover:bg-green-700 text-white"
                    : statusFilter === "invalid"
                    ? "bg-red-600 hover:bg-red-700 text-white"
                    : statusFilter === "risky"
                    ? "bg-amber-500 hover:bg-amber-600 text-white"
                    : "bg-foreground hover:bg-foreground/90 text-background"
                )}
              >
                {isDownloading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                {downloadLabel}
              </button>
            </div>
          </div>

          {/* Filter banner — makes it explicit what will be downloaded */}
          {statusFilter !== "all" && (
            <div className={cn(
              "flex items-center gap-2 px-4 py-2 rounded-lg text-sm border",
              statusFilter === "safe" && "bg-green-50 border-green-200 text-green-800 dark:bg-green-950/20 dark:border-green-900 dark:text-green-400",
              statusFilter === "invalid" && "bg-red-50 border-red-200 text-red-800 dark:bg-red-950/20 dark:border-red-900 dark:text-red-400",
              statusFilter === "risky" && "bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/20 dark:border-amber-900 dark:text-amber-400",
              statusFilter === "unknown" && "bg-muted border-border text-muted-foreground",
            )}>
              <Download className="w-4 h-4 shrink-0" />
              <span>
                Showing <strong>{statusFilter}</strong> emails only — the download button will export{" "}
                <strong>only these</strong>, not the full list.
              </span>
              <button
                onClick={() => handleFilterChange("all")}
                className="ml-auto underline text-xs opacity-70 hover:opacity-100"
              >
                Clear filter
              </button>
            </div>
          )}

          {/* Table */}
          <div className="bg-card border rounded-2xl overflow-hidden shadow-sm">
            {isResultsLoading ? (
              <div className="py-12 flex justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-primary" />
              </div>
            ) : filteredResults.length > 0 ? (
              <>
                <div className="overflow-x-auto max-h-[560px]">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-muted/50 border-b text-muted-foreground font-medium sticky top-0 z-10 backdrop-blur-md">
                      <tr>
                        <th className="px-5 py-3">#</th>
                        <th className="px-5 py-3">Email</th>
                        <th className="px-5 py-3">Status</th>
                        <th className="px-5 py-3">Syntax</th>
                        <th className="px-5 py-3">MX Record</th>
                        <th className="px-5 py-3">SMTP</th>
                        <th className="px-5 py-3">Disposable</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {filteredResults.map((row, idx) => (
                        <tr key={idx} className="hover:bg-muted/30 transition-colors">
                          <td className="px-5 py-3 text-muted-foreground text-xs">
                            {(page - 1) * PAGE_SIZE + idx + 1}
                          </td>
                          <td className="px-5 py-3 font-medium font-mono text-xs">{row.email}</td>
                          <td className="px-5 py-3">
                            <StatusBadge status={row.is_reachable as any} />
                          </td>
                          <td className="px-5 py-3 text-muted-foreground">
                            {row.syntax?.is_valid_syntax ? "✓ Valid" : "✗ Invalid"}
                          </td>
                          <td className="px-5 py-3 text-muted-foreground">
                            {row.mx?.accepts_mail ? "✓ Accepts" : "✗ None"}
                          </td>
                          <td className="px-5 py-3 text-muted-foreground">
                            {row.smtp?.is_deliverable ? "✓ Deliverable" : "✗ No"}
                          </td>
                          <td className="px-5 py-3 text-muted-foreground">
                            {row.misc?.is_disposable ? "⚠ Yes" : "No"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                <div className="flex items-center justify-between px-5 py-3 border-t bg-muted/20 text-sm text-muted-foreground">
                  <span>
                    Page {page} · showing {(page - 1) * PAGE_SIZE + 1}–{(page - 1) * PAGE_SIZE + filteredResults.length}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => loadPage(page - 1, statusFilter)}
                      disabled={page === 1 || isResultsLoading}
                      className="p-1.5 rounded border bg-background hover:bg-muted disabled:opacity-40 transition-colors"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => loadPage(page + 1, statusFilter)}
                      disabled={!hasMore || isResultsLoading}
                      className="p-1.5 rounded border bg-background hover:bg-muted disabled:opacity-40 transition-colors"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="py-12 text-center text-muted-foreground">
                <p className="text-base font-medium">No results match your filter.</p>
                <button
                  onClick={() => handleFilterChange("all")}
                  className="mt-2 text-primary text-sm hover:underline"
                >
                  Show all
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Running state */}
      {(job.status === "running" || job.status === "pending") && (
        <div className="bg-card border rounded-2xl p-8 text-center text-muted-foreground">
          <Loader2 className="w-8 h-8 animate-spin mx-auto mb-3 text-primary" />
          <p className="font-medium">Verifying emails…</p>
          <p className="text-sm mt-1">
            {job.processed.toLocaleString()} of {job.total.toLocaleString()} processed. Results will appear here when complete.
          </p>
        </div>
      )}

      {job.status === "failed" && (
        <div className="bg-destructive/10 border border-destructive/20 p-6 rounded-2xl text-destructive space-y-4">
          <h3 className="font-bold flex items-center gap-2">
            <AlertCircle className="w-5 h-5" /> Job Failed
          </h3>
          <p className="text-sm">
            This job was interrupted (e.g. by a server restart). The {job.processed.toLocaleString()} results already processed have been saved.
            You can resume processing the remaining {(job.total - job.processed).toLocaleString()} emails.
          </p>
          {resumeMessage && (
            <p className="text-sm font-medium">{resumeMessage}</p>
          )}
          <button
            onClick={handleResume}
            disabled={isResuming}
            className="flex items-center gap-2 px-4 py-2 bg-destructive text-destructive-foreground rounded-lg text-sm font-medium hover:bg-destructive/90 disabled:opacity-50 transition-colors"
          >
            {isResuming ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
            {isResuming ? "Resuming…" : "Resume Job"}
          </button>
        </div>
      )}
    </div>
  );
}
