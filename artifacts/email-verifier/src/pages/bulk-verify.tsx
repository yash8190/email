import React, { useState, useRef, useCallback } from "react";
import { useLocation } from "wouter";
import {
  Upload, Play, FileText, X, ChevronRight, Layers,
  CheckCircle2, Loader2, AlertCircle,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import Papa from "papaparse";
import { cn } from "@/lib/utils";

const BATCH_SIZE = 25_000;

type Stage =
  | { kind: "idle" }
  | { kind: "parsing" }
  | { kind: "preview"; emails: string[]; fileName: string }
  | { kind: "submitting"; batches: number; done: number }
  | { kind: "success"; batches: number; total: number };

function splitIntoBatches<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function extractEmailsFromText(text: string): string[] {
  return text.split(/[\r\n,;|\t]+/).map((s) => s.trim()).filter((s) => s.includes("@"));
}

export default function BulkVerify() {
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [inputText, setInputText] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  // ─── File parsing ──────────────────────────────────────────────────────────

  const parseFile = useCallback((file: File) => {
    setStage({ kind: "parsing" });

    if (file.name.toLowerCase().endsWith(".csv")) {
      const allEmails: string[] = [];
      Papa.parse(file, {
        worker: false,
        step: (row) => {
          const cells = (row.data as any[]).flat().map(String);
          for (const cell of cells) {
            const trimmed = cell.trim();
            if (trimmed.includes("@")) allEmails.push(trimmed);
          }
        },
        complete: () => {
          const unique = [...new Set(allEmails)];
          setStage({ kind: "preview", emails: unique, fileName: file.name });
        },
        error: () => {
          toast({ title: "Parse error", description: "Could not read the CSV file.", variant: "destructive" });
          setStage({ kind: "idle" });
        },
      });
    } else {
      const reader = new FileReader();
      reader.onload = (e) => {
        const text = e.target?.result as string;
        const emails = extractEmailsFromText(text);
        const unique = [...new Set(emails)];
        setStage({ kind: "preview", emails: unique, fileName: file.name });
      };
      reader.onerror = () => {
        toast({ title: "Read error", description: "Could not read the file.", variant: "destructive" });
        setStage({ kind: "idle" });
      };
      reader.readAsText(file);
    }
  }, [toast]);

  // ─── Drag & drop ──────────────────────────────────────────────────────────

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) parseFile(file);
  }, [parseFile]);

  const onDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDragging(true); };
  const onDragLeave = () => setIsDragging(false);

  // ─── Submit: split + create jobs ──────────────────────────────────────────

  const handleSubmit = async () => {
    let allEmails: string[] = [];

    if (stage.kind === "preview") {
      allEmails = stage.emails;
    } else {
      // Paste-only mode
      const pasted = extractEmailsFromText(inputText);
      allEmails = [...new Set(pasted)];
    }

    // Mix pasted + file if both present
    if (stage.kind === "preview" && inputText.trim()) {
      const pasted = extractEmailsFromText(inputText);
      allEmails = [...new Set([...stage.emails, ...pasted])];
    }

    if (allEmails.length === 0) {
      toast({ title: "No emails", description: "Please upload a file or paste email addresses.", variant: "destructive" });
      return;
    }

    const batches = splitIntoBatches(allEmails, BATCH_SIZE);
    const totalBatches = batches.length;

    setStage({ kind: "submitting", batches: totalBatches, done: 0 });

    let created = 0;
    let failed = 0;

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i]!;
      const batchName = totalBatches > 1
        ? `Batch ${i + 1}/${totalBatches}`
        : undefined;

      try {
        const res = await fetch("/api/v1/bulk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ emails: batch, name: batchName }),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          console.error(`Batch ${i + 1} failed:`, data);
          failed++;
        } else {
          created++;
        }
      } catch (err) {
        console.error(`Batch ${i + 1} network error:`, err);
        failed++;
      }

      setStage({ kind: "submitting", batches: totalBatches, done: i + 1 });

      // Small gap between HTTP requests to avoid overwhelming the server
      if (i < batches.length - 1) await sleep(100);
    }

    if (failed === 0) {
      setStage({ kind: "success", batches: totalBatches, total: allEmails.length });
    } else {
      toast({
        title: `${created} of ${totalBatches} batches queued`,
        description: `${failed} batch${failed > 1 ? "es" : ""} failed to submit. Check your connection and retry.`,
        variant: "destructive",
      });
      setStage({ kind: "success", batches: created, total: created * BATCH_SIZE });
    }
  };

  const reset = () => {
    setStage({ kind: "idle" });
    setInputText("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // ─── Derived values ────────────────────────────────────────────────────────

  const previewEmails = stage.kind === "preview" ? stage.emails : [];
  const pastedEmails = inputText.trim() ? extractEmailsFromText(inputText) : [];
  const totalUnique = [...new Set([...previewEmails, ...pastedEmails])].length;
  const batchCount = Math.ceil(totalUnique / BATCH_SIZE);
  const isReady = totalUnique > 0 && stage.kind !== "parsing" && stage.kind !== "submitting" && stage.kind !== "success";

  // ─── Render ───────────────────────────────────────────────────────────────

  if (stage.kind === "success") {
    return (
      <div className="max-w-2xl mx-auto text-center space-y-8 py-16 animate-fade-in">
        <div className="inline-flex items-center justify-center w-20 h-20 rounded-full bg-green-100 dark:bg-green-900/30">
          <CheckCircle2 className="w-10 h-10 text-green-600 dark:text-green-400" />
        </div>
        <div>
          <h1 className="text-3xl font-bold">All Batches Queued!</h1>
          <p className="text-muted-foreground mt-3 text-lg">
            {stage.total.toLocaleString()} emails split into{" "}
            <strong>{stage.batches}</strong> batch{stage.batches !== 1 ? "es" : ""} of up to {BATCH_SIZE.toLocaleString()} each.
          </p>
          <p className="text-sm text-muted-foreground mt-2">
            Up to {MAX_CONCURRENT_JOBS_DISPLAY} batches run at the same time. Jobs will appear in your history in order.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <button
            onClick={() => setLocation("/jobs")}
            className="px-6 py-3 rounded-xl bg-primary text-primary-foreground font-semibold hover:bg-primary/90 transition-colors flex items-center gap-2 justify-center"
          >
            View Jobs <ChevronRight className="w-4 h-4" />
          </button>
          <button
            onClick={reset}
            className="px-6 py-3 rounded-xl border font-semibold hover:bg-muted transition-colors"
          >
            Upload Another File
          </button>
        </div>
      </div>
    );
  }

  if (stage.kind === "submitting") {
    const pct = stage.batches > 0 ? Math.round((stage.done / stage.batches) * 100) : 0;
    return (
      <div className="max-w-xl mx-auto text-center space-y-8 py-16">
        <Loader2 className="w-12 h-12 animate-spin mx-auto text-primary" />
        <div>
          <h2 className="text-2xl font-bold">Queuing Batches…</h2>
          <p className="text-muted-foreground mt-2">
            Submitting batch {stage.done} of {stage.batches}
          </p>
        </div>
        <div className="space-y-2">
          <div className="h-3 w-full bg-muted rounded-full overflow-hidden">
            <div
              className="h-full bg-primary rounded-full transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="text-sm text-muted-foreground">{pct}% submitted</p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-8 animate-fade-in">
      <div className="space-y-2">
        <h1 className="text-3xl md:text-4xl font-bold">Bulk Verification</h1>
        <p className="text-muted-foreground text-lg">
          Upload a CSV/TXT or paste emails. Large files are automatically split into batches of{" "}
          {BATCH_SIZE.toLocaleString()}.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* ── File Upload ── */}
        <div className="bg-card border rounded-2xl p-6 shadow-sm flex flex-col gap-4">
          <h3 className="font-semibold text-lg">Upload File</h3>

          {stage.kind === "parsing" ? (
            <div className="flex-1 flex flex-col items-center justify-center border rounded-xl bg-muted/20 min-h-[260px]">
              <Loader2 className="w-8 h-8 animate-spin text-primary mb-3" />
              <p className="font-medium">Parsing file…</p>
              <p className="text-sm text-muted-foreground mt-1">This may take a moment for large files</p>
            </div>
          ) : stage.kind === "preview" ? (
            <div className="flex-1 flex flex-col items-center justify-center border rounded-xl bg-muted/20 min-h-[260px]">
              <FileText className="w-12 h-12 text-primary mb-3" />
              <p className="font-semibold truncate max-w-[220px]">{stage.fileName}</p>
              <p className="text-sm text-muted-foreground mt-1">
                {stage.emails.length.toLocaleString()} unique emails found
              </p>
              <button
                onClick={reset}
                className="mt-4 text-destructive text-sm font-medium flex items-center gap-1 hover:underline"
              >
                <X className="w-4 h-4" /> Remove
              </button>
            </div>
          ) : (
            <label
              onDrop={onDrop}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              className={cn(
                "flex-1 flex flex-col items-center justify-center border-2 border-dashed rounded-xl cursor-pointer transition-colors min-h-[260px]",
                isDragging
                  ? "border-primary bg-primary/5"
                  : "border-border hover:bg-muted/30 hover:border-primary/50",
              )}
            >
              <div className={cn(
                "p-4 rounded-full mb-4 transition-transform",
                isDragging ? "bg-primary/20 scale-110" : "bg-primary/5"
              )}>
                <Upload className="w-8 h-8 text-primary" />
              </div>
              <p className="font-semibold">Click or drag & drop</p>
              <p className="text-sm text-muted-foreground mt-1">CSV or TXT — any size</p>
              <p className="text-xs text-muted-foreground mt-3 px-4 text-center">
                Files with 1M+ emails are automatically split into 25,000-email batches
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.txt"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) parseFile(file);
                }}
              />
            </label>
          )}
        </div>

        {/* ── Paste Area ── */}
        <div className="bg-card border rounded-2xl p-6 shadow-sm flex flex-col gap-4">
          <h3 className="font-semibold text-lg">Or Paste Emails</h3>
          <textarea
            className="flex-1 min-h-[260px] w-full bg-muted/30 border rounded-xl p-4 resize-none focus:outline-none focus:ring-2 focus:ring-primary/20 placeholder:text-muted-foreground/50 text-sm font-mono"
            placeholder={"john@example.com\njane@company.com\nhello@startup.io"}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
          />
        </div>
      </div>

      {/* ── Batch Preview ── */}
      {totalUnique > 0 && (
        <div className={cn(
          "border rounded-2xl p-5 shadow-sm",
          batchCount > 1 ? "bg-blue-50 border-blue-200 dark:bg-blue-950/20 dark:border-blue-900" : "bg-card"
        )}>
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-3">
              <div className="bg-primary/10 text-primary p-3 rounded-xl font-bold text-xl min-w-[3.5rem] text-center">
                {totalUnique.toLocaleString()}
              </div>
              <div>
                <p className="font-semibold">Total unique emails</p>
                <p className="text-sm text-muted-foreground">
                  {batchCount > 1
                    ? `Will be split into ${batchCount} batches of up to ${BATCH_SIZE.toLocaleString()} each`
                    : "Single batch — no splitting needed"}
                </p>
              </div>
            </div>

            {batchCount > 1 && (
              <div className="flex items-center gap-2 px-3 py-2 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 rounded-lg text-sm font-medium ml-auto">
                <Layers className="w-4 h-4" />
                {batchCount} batches × {BATCH_SIZE.toLocaleString()}
              </div>
            )}
          </div>

          {batchCount > 1 && (
            <div className="mt-3 text-sm text-blue-600 dark:text-blue-400 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Batches are queued and processed up to {MAX_CONCURRENT_JOBS_DISPLAY} at a time. All will appear in your job history. You can close this tab — they'll keep running on the server.
              </span>
            </div>
          )}
        </div>
      )}

      {/* ── Start Button ── */}
      <div className="flex justify-end">
        <button
          onClick={handleSubmit}
          disabled={!isReady}
          className="px-10 py-3.5 rounded-xl font-semibold bg-gradient-to-r from-primary to-blue-600 text-white shadow-lg shadow-primary/25 hover:shadow-xl hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200 flex items-center gap-2"
        >
          <Play className="w-4 h-4 fill-current" />
          {batchCount > 1 ? `Queue ${batchCount} Batches` : "Start Verification"}
        </button>
      </div>
    </div>
  );
}

const MAX_CONCURRENT_JOBS_DISPLAY = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
