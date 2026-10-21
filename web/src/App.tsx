import { Route, Routes } from "react-router-dom";
import { api } from "./api";
import { Layout } from "./components/Layout";
import { MeContext, useAsync } from "./hooks";
import { AdminPage } from "./pages/AdminPage";
import { InterventionsPage } from "./pages/InterventionsPage";
import { NotFound } from "./pages/NotFound";
import { RunPage } from "./pages/RunPage";
import { RunsPage } from "./pages/RunsPage";
import { SamplePage } from "./pages/SamplePage";
import { SearchPage } from "./pages/SearchPage";
import { TokensPage } from "./pages/TokensPage";

export function App() {
  const me = useAsync(() => api.me(), []);
  return (
    <MeContext.Provider value={me.data}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<RunsPage />} />
          <Route path="runs/:slug" element={<RunPage />} />
          <Route path="samples/:id" element={<SamplePage />} />
          <Route path="interventions" element={<InterventionsPage />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="settings/tokens" element={<TokensPage />} />
          <Route path="admin" element={<AdminPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </MeContext.Provider>
  );
}
