import React from "react";
import { Link, useLocation } from "wouter";
import { motion } from "framer-motion";
import { 
  CheckCircle2, 
  Layers, 
  History, 
  Menu,
  X,
  MailSearch
} from "lucide-react";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { href: "/", label: "Single Check", icon: CheckCircle2 },
  { href: "/bulk", label: "Bulk Verify", icon: Layers },
  { href: "/jobs", label: "Job History", icon: History },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = React.useState(false);

  return (
    <div className="min-h-screen bg-background flex flex-col md:flex-row">
      {/* Mobile Header */}
      <header className="md:hidden glass sticky top-0 z-50 flex items-center justify-between px-4 py-3">
        <div className="flex items-center gap-2 text-primary">
          <MailSearch className="w-6 h-6" />
          <span className="font-display font-bold text-lg text-foreground">Reacher</span>
        </div>
        <button 
          onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
          className="p-2 -mr-2 text-muted-foreground hover:text-foreground transition-colors"
        >
          {isMobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
        </button>
      </header>

      {/* Sidebar Navigation */}
      <aside className={cn(
        "fixed inset-y-0 left-0 z-40 w-64 glass border-r md:sticky md:top-0 md:h-screen flex-col transition-transform duration-300 ease-in-out md:translate-x-0",
        isMobileMenuOpen ? "translate-x-0" : "-translate-x-full"
      )}>
        <div className="p-6 hidden md:flex items-center gap-3 text-primary">
          <div className="bg-gradient-to-br from-primary to-accent p-2 rounded-xl text-white shadow-lg shadow-primary/20">
            <MailSearch className="w-6 h-6" />
          </div>
          <span className="font-display font-bold text-2xl text-foreground tracking-tight">Reacher</span>
        </div>
        
        <nav className="flex-1 px-4 py-8 md:py-4 space-y-2 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const isActive = location === item.href || (item.href !== "/" && location.startsWith(item.href));
            return (
              <Link 
                key={item.href} 
                href={item.href}
                onClick={() => setIsMobileMenuOpen(false)}
                className={cn(
                  "flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 group relative",
                  isActive 
                    ? "text-primary font-semibold" 
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                {isActive && (
                  <motion.div 
                    layoutId="sidebar-active" 
                    className="absolute inset-0 bg-primary/10 rounded-xl" 
                    initial={false}
                    transition={{ type: "spring", stiffness: 300, damping: 30 }}
                  />
                )}
                <item.icon className={cn(
                  "w-5 h-5 relative z-10 transition-transform duration-200", 
                  isActive ? "scale-110" : "group-hover:scale-110"
                )} />
                <span className="relative z-10">{item.label}</span>
              </Link>
            );
          })}
        </nav>
        
        <div className="p-4 mt-auto">
          <div className="bg-gradient-to-br from-muted/50 to-muted p-4 rounded-2xl border border-border/50 text-sm">
            <p className="font-medium text-foreground">API Limits</p>
            <div className="mt-3 space-y-2">
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Requests</span>
                <span className="font-medium">4,231 / 10k</span>
              </div>
              <div className="h-1.5 w-full bg-border rounded-full overflow-hidden">
                <div className="h-full bg-primary w-[42%] rounded-full"></div>
              </div>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 flex flex-col h-screen overflow-y-auto bg-gray-50/30 dark:bg-background/50">
        <div className="flex-1 w-full max-w-7xl mx-auto p-4 md:p-8 animate-fade-in">
          {children}
        </div>
      </main>

      {/* Mobile overlay */}
      {isMobileMenuOpen && (
        <div 
          className="fixed inset-0 bg-background/80 backdrop-blur-sm z-30 md:hidden"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}
    </div>
  );
}
