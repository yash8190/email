import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { Layout } from "@/components/layout";
import SingleCheck from "@/pages/single-check";
import BulkVerify from "@/pages/bulk-verify";
import JobsHistory from "@/pages/jobs-history";
import JobDetail from "@/pages/job-detail";
import NotFound from "@/pages/not-found";

// Initialize Query Client with defaults for polling
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function Router() {
  return (
    <Layout>
      <Switch>
        <Route path="/" component={SingleCheck} />
        <Route path="/bulk" component={BulkVerify} />
        <Route path="/jobs" component={JobsHistory} />
        <Route path="/jobs/:id" component={JobDetail} />
        <Route component={NotFound} />
      </Switch>
    </Layout>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
        <Router />
      </WouterRouter>
      <Toaster />
    </QueryClientProvider>
  );
}

export default App;
