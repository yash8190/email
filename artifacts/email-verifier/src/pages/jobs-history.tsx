import React from "react";
import { Link } from "wouter";
import { useListBulkJobs, useDeleteBulkJob } from "@workspace/api-client-react";
import { format, parseISO } from "date-fns";
import { Trash2, ExternalLink, Loader2, RefreshCw, History } from "lucide-react";
import { cn } from "@/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { getListBulkJobsQueryKey } from "@workspace/api-client-react";

export default function JobsHistory() {
  const queryClient = useQueryClient();
  const { data: jobs, isLoading, error, refetch, isRefetching } = useListBulkJobs();
  const deleteMutation = useDeleteBulkJob({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListBulkJobsQueryKey() });
      }
    }
  });

  if (isLoading) {
    return (
      <div className="h-[60vh] flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-destructive/10 text-destructive p-6 rounded-xl border border-destructive/20 text-center">
        <p className="font-medium">Failed to load jobs.</p>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div className="space-y-1">
          <h1 className="text-3xl md:text-4xl">Job History</h1>
          <p className="text-muted-foreground text-lg">View past bulk verification results.</p>
        </div>
        <button 
          onClick={() => refetch()}
          disabled={isRefetching}
          className="flex items-center gap-2 px-4 py-2 bg-card border rounded-lg hover:bg-muted transition-colors text-sm font-medium"
        >
          <RefreshCw className={cn("w-4 h-4", isRefetching && "animate-spin")} />
          Refresh
        </button>
      </div>

      <div className="bg-card border rounded-2xl overflow-hidden shadow-sm">
        {jobs && jobs.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-muted/50 border-b text-muted-foreground font-medium">
                <tr>
                  <th className="px-6 py-4">Job ID</th>
                  <th className="px-6 py-4">Date</th>
                  <th className="px-6 py-4">Status</th>
                  <th className="px-6 py-4">Progress</th>
                  <th className="px-6 py-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {jobs.sort((a,b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()).map((job) => (
                  <tr key={job.id} className="hover:bg-muted/30 transition-colors group">
                    <td className="px-6 py-4 font-mono text-xs">{job.id.slice(0, 8)}...</td>
                    <td className="px-6 py-4">
                      {format(parseISO(job.created_at), "MMM d, yyyy HH:mm")}
                    </td>
                    <td className="px-6 py-4">
                      <span className={cn(
                        "inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium border",
                        job.status === "completed" && "bg-success/10 text-success border-success/20",
                        job.status === "running" && "bg-primary/10 text-primary border-primary/20",
                        job.status === "failed" && "bg-destructive/10 text-destructive border-destructive/20",
                        job.status === "pending" && "bg-muted text-muted-foreground border-border",
                      )}>
                        {job.status.charAt(0).toUpperCase() + job.status.slice(1)}
                      </span>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="w-24 h-2 bg-muted rounded-full overflow-hidden">
                          <div 
                            className={cn(
                              "h-full rounded-full transition-all duration-500",
                              job.status === "completed" ? "bg-success" : "bg-primary"
                            )} 
                            style={{ width: `${Math.max(5, (job.processed / job.total) * 100)}%` }}
                          />
                        </div>
                        <span className="text-xs text-muted-foreground w-12">
                          {job.processed} / {job.total}
                        </span>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <Link 
                          href={`/jobs/${job.id}`}
                          className="p-2 text-muted-foreground hover:text-primary bg-background rounded-lg border shadow-sm transition-colors"
                          title="View Details"
                        >
                          <ExternalLink className="w-4 h-4" />
                        </Link>
                        <button
                          onClick={() => {
                            if(confirm("Delete this job history?")) {
                              deleteMutation.mutate({ jobId: job.id });
                            }
                          }}
                          className="p-2 text-muted-foreground hover:text-destructive bg-background rounded-lg border shadow-sm transition-colors"
                          title="Delete Job"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-12 text-center text-muted-foreground">
            <History className="w-12 h-12 mx-auto mb-4 opacity-20" />
            <p className="text-lg font-medium">No jobs found</p>
            <p className="text-sm mt-1">Start a bulk verification to see it here.</p>
            <Link 
              href="/bulk" 
              className="inline-block mt-4 text-primary font-medium hover:underline"
            >
              Go to Bulk Verify →
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
