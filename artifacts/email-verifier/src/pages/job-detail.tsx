import React, { useState } from "react";
import { useParams, Link } from "wouter";
import { useGetBulkJob, useGetBulkJobResults } from "@workspace/api-client-react";
import { Download, ArrowLeft, Loader2, Search, Filter } from "lucide-react";
import { StatusBadge, ReachableStatus } from "@/components/status-badge";
import { cn } from "@/lib/utils";
import Papa from "papaparse";
import { format, parseISO } from "date-fns";

export default function JobDetail() {
  const params = useParams();
  const jobId = params.id as string;
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const { data: job, isLoading: isJobLoading } = useGetBulkJob(jobId, {
    query: {
      refetchInterval: (query) => {
        const status = query.state.data?.status;
        if (status === 'pending' || status === 'running') return 2000;
        return false;
      }
    }
  });

  const isCompleted = job?.status === "completed";

  const { data: results, isLoading: isResultsLoading } = useGetBulkJobResults(jobId, {
    query: {
      enabled: isCompleted
    }
  });

  const handleDownloadCsv = () => {
    if (!results) return;
    
    const csvData = results.map(r => ({
      Email: r.email,
      Status: r.is_reachable,
      'Valid Syntax': r.syntax?.is_valid_syntax ? 'Yes' : 'No',
      'MX Accepts Mail': r.mx?.accepts_mail ? 'Yes' : 'No',
      'SMTP Deliverable': r.smtp?.is_deliverable ? 'Yes' : 'No',
      'Disposable': r.misc?.is_disposable ? 'Yes' : 'No',
      'Role Account': r.misc?.is_role_account ? 'Yes' : 'No'
    }));

    const csv = Papa.unparse(csvData);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `verification-results-${jobId.slice(0,8)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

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
        <Link href="/jobs" className="text-primary hover:underline mt-4 inline-block">Return to history</Link>
      </div>
    );
  }

  const progress = job.total > 0 ? Math.round((job.processed / job.total) * 100) : 0;

  // Filter logic
  const filteredResults = results?.filter(r => {
    const matchesSearch = r.email.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = statusFilter === "all" || r.is_reachable === statusFilter;
    return matchesSearch && matchesStatus;
  }) || [];

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-fade-in">
      {/* Header & Back Button */}
      <div className="flex items-center gap-4">
        <Link 
          href="/jobs" 
          className="p-2 bg-card border rounded-full hover:bg-muted transition-colors"
        >
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-3">
            Job Details
            <span className="text-sm font-mono font-normal text-muted-foreground bg-muted px-2 py-1 rounded">
              {job.id}
            </span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Created {format(parseISO(job.created_at), "MMM d, yyyy 'at' HH:mm")}
          </p>
        </div>
      </div>

      {/* Progress Card */}
      <div className="bg-card border rounded-2xl p-6 shadow-sm relative overflow-hidden">
        {job.status === "running" && (
          <div className="absolute top-0 left-0 w-full h-1 bg-primary/20">
            <div className="h-full bg-primary animate-pulse" style={{ width: `${progress}%` }}></div>
          </div>
        )}
        
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-1">
            <p className="text-sm font-medium text-muted-foreground uppercase tracking-wider">Status</p>
            <div className="flex items-center gap-3">
              <div className={cn(
                "w-3 h-3 rounded-full",
                job.status === "completed" ? "bg-success" : 
                job.status === "failed" ? "bg-destructive" : 
                "bg-primary animate-pulse"
              )} />
              <span className="text-2xl font-bold capitalize">{job.status}</span>
            </div>
          </div>

          <div className="flex-1 max-w-md w-full">
            <div className="flex justify-between text-sm mb-2">
              <span className="font-medium text-foreground">Progress</span>
              <span className="text-muted-foreground">{job.processed} / {job.total} emails</span>
            </div>
            <div className="h-3 w-full bg-muted rounded-full overflow-hidden">
              <div 
                className={cn(
                  "h-full rounded-full transition-all duration-500",
                  job.status === "completed" ? "bg-success" : "bg-primary"
                )}
                style={{ width: `${Math.max(2, progress)}%` }}
              ></div>
            </div>
          </div>
        </div>
      </div>

      {/* Results Section */}
      {isCompleted && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <h2 className="text-xl font-bold">Results Data</h2>
            
            <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
              <div className="relative flex-1 sm:flex-initial">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input 
                  type="text" 
                  placeholder="Search emails..."
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  className="w-full sm:w-64 pl-9 pr-4 py-2 bg-card border rounded-lg text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                />
              </div>
              <select 
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value)}
                className="bg-card border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-primary"
              >
                <option value="all">All Statuses</option>
                <option value="safe">Safe</option>
                <option value="invalid">Invalid</option>
                <option value="risky">Risky</option>
                <option value="unknown">Unknown</option>
              </select>
              <button 
                onClick={handleDownloadCsv}
                disabled={!results || results.length === 0}
                className="flex items-center gap-2 bg-foreground text-background hover:bg-foreground/90 px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                Export CSV
              </button>
            </div>
          </div>

          <div className="bg-card border rounded-2xl overflow-hidden shadow-sm">
            {isResultsLoading ? (
              <div className="py-12 flex justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-primary" />
              </div>
            ) : filteredResults.length > 0 ? (
              <div className="overflow-x-auto max-h-[600px]">
                <table className="w-full text-sm text-left relative">
                  <thead className="bg-muted/50 border-b text-muted-foreground font-medium sticky top-0 z-10 backdrop-blur-md">
                    <tr>
                      <th className="px-6 py-4">Email</th>
                      <th className="px-6 py-4">Status</th>
                      <th className="px-6 py-4">Syntax</th>
                      <th className="px-6 py-4">MX Record</th>
                      <th className="px-6 py-4">SMTP</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredResults.map((row, idx) => (
                      <tr key={idx} className="hover:bg-muted/30 transition-colors">
                        <td className="px-6 py-3 font-medium">{row.email}</td>
                        <td className="px-6 py-3">
                          <StatusBadge status={row.is_reachable} />
                        </td>
                        <td className="px-6 py-3 text-muted-foreground">
                          {row.syntax?.is_valid_syntax ? "Valid" : "Invalid"}
                        </td>
                        <td className="px-6 py-3 text-muted-foreground">
                          {row.mx?.accepts_mail ? "Accepts" : "Rejects"}
                        </td>
                        <td className="px-6 py-3 text-muted-foreground">
                          {row.smtp?.is_deliverable ? "Deliverable" : "Undeliverable"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="py-12 text-center text-muted-foreground">
                <Filter className="w-12 h-12 mx-auto mb-3 opacity-20" />
                <p>No results match your filters.</p>
              </div>
            )}
          </div>
        </div>
      )}
      
      {job.status === "failed" && (
        <div className="bg-destructive/10 border border-destructive/20 p-6 rounded-2xl text-destructive mt-6">
          <h3 className="font-bold mb-2 flex items-center gap-2"><AlertCircle className="w-5 h-5"/> Job Failed</h3>
          <p>There was an error processing this verification job. Please try again.</p>
        </div>
      )}
    </div>
  );
}
