import React, { useState } from "react";
import { motion } from "framer-motion";
import { Search, Loader2, Server, Shield, Mail, AlertCircle, CheckCircle2, XCircle } from "lucide-react";
import { useCheckEmail } from "@workspace/api-client-react";
import { StatusBadge } from "@/components/status-badge";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";

export default function SingleCheck() {
  const [email, setEmail] = useState("");
  const { toast } = useToast();
  
  const checkMutation = useCheckEmail({
    mutation: {
      onError: (err: any) => {
        toast({
          title: "Verification Failed",
          description: err.message || "An error occurred while verifying the email.",
          variant: "destructive"
        });
      }
    }
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !email.includes("@")) {
      toast({ title: "Invalid Input", description: "Please enter a valid email address.", variant: "destructive" });
      return;
    }
    checkMutation.mutate({ data: { email } });
  };

  const result = checkMutation.data;

  return (
    <div className="space-y-8 max-w-4xl mx-auto">
      <div className="space-y-2">
        <h1 className="text-3xl md:text-4xl">Verify an Email Address</h1>
        <p className="text-muted-foreground text-lg">Check deliverability, MX records, and syntax instantly.</p>
      </div>

      <div className="bg-card p-2 md:p-3 rounded-2xl md:rounded-full border shadow-lg shadow-black/5 flex flex-col md:flex-row gap-2 relative z-10">
        <form onSubmit={handleSubmit} className="flex-1 flex flex-col md:flex-row gap-2 w-full">
          <div className="relative flex-1 flex items-center">
            <Mail className="absolute left-4 w-5 h-5 text-muted-foreground" />
            <input 
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="e.g. hello@reacher.email"
              className="w-full pl-12 pr-4 py-3 md:py-4 bg-transparent border-none outline-none text-base md:text-lg focus:ring-0 placeholder:text-muted-foreground/60"
            />
          </div>
          <button 
            type="submit"
            disabled={checkMutation.isPending || !email}
            className="bg-primary hover:bg-primary/90 text-primary-foreground px-8 py-3 md:py-4 rounded-xl md:rounded-full font-semibold flex items-center justify-center gap-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-md shadow-primary/20 hover:shadow-lg hover:-translate-y-0.5 active:translate-y-0"
          >
            {checkMutation.isPending ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <Search className="w-5 h-5" />
            )}
            <span>Verify</span>
          </button>
        </form>
      </div>

      {checkMutation.isPending && (
        <div className="py-20 flex flex-col items-center justify-center text-muted-foreground animate-pulse">
          <Loader2 className="w-12 h-12 animate-spin text-primary/50 mb-4" />
          <p>Connecting to mail servers...</p>
        </div>
      )}

      {result && !checkMutation.isPending && (
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-6"
        >
          {/* Main Status Hero Card */}
          <div className="bg-card border rounded-3xl p-6 md:p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6 shadow-sm overflow-hidden relative">
            <div className="absolute top-0 right-0 w-64 h-64 bg-primary/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/3"></div>
            
            <div className="space-y-2 relative z-10">
              <h2 className="text-2xl font-bold font-display">{result.email}</h2>
              <p className="text-muted-foreground">Verification completed successfully.</p>
            </div>
            <div className="relative z-10">
              <StatusBadge status={result.is_reachable} className="text-sm px-4 py-2" />
            </div>
          </div>

          {/* Details Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            
            {/* Syntax Card */}
            <div className="bg-card border rounded-2xl p-5 card-hover">
              <div className="flex items-center gap-3 mb-4">
                <div className="bg-blue-100 dark:bg-blue-900/30 p-2 rounded-lg text-blue-600 dark:text-blue-400">
                  <Mail className="w-5 h-5" />
                </div>
                <h3 className="font-semibold text-lg">Syntax</h3>
              </div>
              <ul className="space-y-3 text-sm">
                <li className="flex justify-between">
                  <span className="text-muted-foreground">Format Valid</span>
                  <BooleanIcon value={result.syntax?.is_valid_syntax} />
                </li>
                <li className="flex justify-between">
                  <span className="text-muted-foreground">Username</span>
                  <span className="font-medium truncate max-w-[120px]">{result.syntax?.username || '-'}</span>
                </li>
                <li className="flex justify-between">
                  <span className="text-muted-foreground">Domain</span>
                  <span className="font-medium truncate max-w-[120px]">{result.syntax?.domain || '-'}</span>
                </li>
              </ul>
            </div>

            {/* MX Card */}
            <div className="bg-card border rounded-2xl p-5 card-hover">
              <div className="flex items-center gap-3 mb-4">
                <div className="bg-purple-100 dark:bg-purple-900/30 p-2 rounded-lg text-purple-600 dark:text-purple-400">
                  <Server className="w-5 h-5" />
                </div>
                <h3 className="font-semibold text-lg">MX Records</h3>
              </div>
              <ul className="space-y-3 text-sm">
                <li className="flex justify-between">
                  <span className="text-muted-foreground">Accepts Mail</span>
                  <BooleanIcon value={result.mx?.accepts_mail} />
                </li>
                <li className="flex justify-between flex-col gap-1">
                  <span className="text-muted-foreground">Records Found</span>
                  <span className="font-medium text-xs bg-muted p-2 rounded-md break-all">
                    {result.mx?.records && result.mx.records.length > 0 
                      ? result.mx.records[0] + (result.mx.records.length > 1 ? ` (+${result.mx.records.length - 1} more)` : '')
                      : 'None'}
                  </span>
                </li>
              </ul>
            </div>

            {/* SMTP Card */}
            <div className="bg-card border rounded-2xl p-5 card-hover">
              <div className="flex items-center gap-3 mb-4">
                <div className="bg-emerald-100 dark:bg-emerald-900/30 p-2 rounded-lg text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <h3 className="font-semibold text-lg">SMTP</h3>
              </div>
              <ul className="space-y-3 text-sm">
                <li className="flex justify-between">
                  <span className="text-muted-foreground">Deliverable</span>
                  <BooleanIcon value={result.smtp?.is_deliverable} />
                </li>
                <li className="flex justify-between">
                  <span className="text-muted-foreground">Can Connect</span>
                  <BooleanIcon value={result.smtp?.can_connect_smtp} />
                </li>
                <li className="flex justify-between">
                  <span className="text-muted-foreground">Catch All</span>
                  <BooleanIcon value={result.smtp?.is_catch_all} />
                </li>
                <li className="flex justify-between">
                  <span className="text-muted-foreground">Full Inbox</span>
                  <BooleanIcon value={result.smtp?.has_full_inbox} inverted />
                </li>
              </ul>
            </div>

            {/* Misc Card */}
            <div className="bg-card border rounded-2xl p-5 card-hover">
              <div className="flex items-center gap-3 mb-4">
                <div className="bg-orange-100 dark:bg-orange-900/30 p-2 rounded-lg text-orange-600 dark:text-orange-400">
                  <Shield className="w-5 h-5" />
                </div>
                <h3 className="font-semibold text-lg">Risk & Misc</h3>
              </div>
              <ul className="space-y-3 text-sm">
                <li className="flex justify-between">
                  <span className="text-muted-foreground">Disposable</span>
                  <BooleanIcon value={result.misc?.is_disposable} inverted />
                </li>
                <li className="flex justify-between">
                  <span className="text-muted-foreground">Role Account</span>
                  <BooleanIcon value={result.misc?.is_role_account} inverted />
                </li>
              </ul>
            </div>

          </div>
        </motion.div>
      )}
    </div>
  );
}

function BooleanIcon({ value, inverted = false }: { value?: boolean, inverted?: boolean }) {
  if (value === undefined) return <span className="text-muted-foreground">-</span>;
  
  const isGood = inverted ? !value : value;
  
  return isGood ? (
    <CheckCircle2 className="w-4 h-4 text-success" />
  ) : (
    <XCircle className="w-4 h-4 text-destructive" />
  );
}
