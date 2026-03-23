import React, { useState } from "react";
import { useLocation } from "wouter";
import { Upload, Play, AlertCircle, FileText, X } from "lucide-react";
import { useCreateBulkJob } from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";
import Papa from "papaparse";

export default function BulkVerify() {
  const [inputText, setInputText] = useState("");
  const [fileEmails, setFileEmails] = useState<string[]>([]);
  const [fileName, setFileName] = useState<string | null>(null);
  
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const createMutation = useCreateBulkJob({
    mutation: {
      onSuccess: (data) => {
        toast({ title: "Job Created", description: `Started processing ${data.total} emails.` });
        setLocation(`/jobs/${data.id}`);
      },
      onError: (err: any) => {
        toast({ title: "Error", description: err.message || "Failed to create job.", variant: "destructive" });
      }
    }
  });

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setFileName(file.name);
    
    if (file.name.endsWith('.csv')) {
      Papa.parse(file, {
        complete: (results) => {
          // Extract emails from first column or look for 'email' header
          const extracted = results.data
            .flat()
            .map(String)
            .filter(str => str.includes('@'));
          setFileEmails(Array.from(new Set(extracted)));
        }
      });
    } else {
      const reader = new FileReader();
      reader.onload = (event) => {
        const text = event.target?.result as string;
        const extracted = text.split(/[\r\n,]+/).filter(line => line.trim().includes('@'));
        setFileEmails(Array.from(new Set(extracted)));
      };
      reader.readAsText(file);
    }
  };

  const removeFile = () => {
    setFileName(null);
    setFileEmails([]);
  };

  const handleSubmit = () => {
    const textEmails = inputText
      .split(/[\r\n,]+/)
      .map(e => e.trim())
      .filter(e => e.length > 0 && e.includes('@'));
      
    const allEmails = Array.from(new Set([...textEmails, ...fileEmails]));

    if (allEmails.length === 0) {
      toast({ title: "No emails found", description: "Please enter or upload valid email addresses.", variant: "destructive" });
      return;
    }

    if (allEmails.length > 10000) {
      toast({ title: "Limit exceeded", description: "You can process a maximum of 10,000 emails per job.", variant: "destructive" });
      return;
    }

    createMutation.mutate({ data: { emails: allEmails } });
  };

  const totalEmails = new Set([...inputText.split(/[\r\n,]+/).filter(e => e.includes('@')), ...fileEmails]).size;

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="space-y-2">
        <h1 className="text-3xl md:text-4xl">Bulk Verification</h1>
        <p className="text-muted-foreground text-lg">Clean your email list. Upload a CSV/TXT or paste emails below.</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Paste Area */}
        <div className="bg-card border rounded-2xl p-6 shadow-sm flex flex-col">
          <h3 className="font-semibold text-lg mb-4">Paste Emails</h3>
          <textarea
            className="flex-1 min-h-[300px] w-full bg-muted/30 border rounded-xl p-4 resize-none focus:outline-none focus:ring-2 focus:ring-primary/20 placeholder:text-muted-foreground/50"
            placeholder="john@example.com&#10;jane@company.com&#10;hello@startup.io"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
          />
        </div>

        {/* Upload Area */}
        <div className="bg-card border rounded-2xl p-6 shadow-sm flex flex-col">
          <h3 className="font-semibold text-lg mb-4">Upload File</h3>
          
          {!fileName ? (
            <label className="flex-1 flex flex-col items-center justify-center border-2 border-dashed border-border rounded-xl cursor-pointer hover:bg-muted/30 hover:border-primary/50 transition-colors group">
              <div className="p-4 bg-primary/5 rounded-full mb-4 group-hover:scale-110 transition-transform">
                <Upload className="w-8 h-8 text-primary" />
              </div>
              <p className="font-medium">Click to upload or drag & drop</p>
              <p className="text-sm text-muted-foreground mt-1">.CSV or .TXT files only</p>
              <input type="file" accept=".csv,.txt" className="hidden" onChange={handleFileUpload} />
            </label>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center border rounded-xl bg-muted/20">
              <FileText className="w-12 h-12 text-primary mb-3" />
              <p className="font-medium truncate max-w-[200px]">{fileName}</p>
              <p className="text-sm text-muted-foreground mt-1">{fileEmails.length} valid emails found</p>
              <button 
                onClick={removeFile}
                className="mt-4 text-destructive text-sm font-medium flex items-center gap-1 hover:underline"
              >
                <X className="w-4 h-4" /> Remove File
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Action Bar */}
      <div className="bg-card border rounded-2xl p-6 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-sm sticky bottom-4 z-20">
        <div className="flex items-center gap-3">
          <div className="bg-primary/10 text-primary p-3 rounded-xl font-bold text-xl min-w-[3rem] text-center">
            {totalEmails}
          </div>
          <div>
            <p className="font-medium text-foreground">Total unique emails</p>
            <p className="text-sm text-muted-foreground">Ready to process</p>
          </div>
        </div>
        
        <button
          onClick={handleSubmit}
          disabled={totalEmails === 0 || createMutation.isPending}
          className="w-full sm:w-auto px-8 py-3 rounded-xl font-semibold bg-gradient-to-r from-primary to-blue-600 text-white shadow-lg shadow-primary/25 hover:shadow-xl hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200 flex items-center justify-center gap-2"
        >
          {createMutation.isPending ? "Starting..." : "Start Verification"}
          {!createMutation.isPending && <Play className="w-4 h-4 fill-current" />}
        </button>
      </div>
    </div>
  );
}
