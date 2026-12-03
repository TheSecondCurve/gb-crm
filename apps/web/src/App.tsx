import { Navigate, Route, Routes } from "react-router-dom";

import { useAuth } from "./auth/AuthProvider";
import { AppLayout } from "./layout/AppLayout";
import { homePath, NoPagesPlaceholder, PageGuard } from "./components/PageGuard";
import { LoginPage } from "./pages/LoginPage";
import { CustomersPage } from "./pages/CustomersPage";
import { CustomerOverviewPage } from "./pages/CustomerOverviewPage";
import { SettingsPage } from "./pages/SettingsPage";
import { AuthTokensPage } from "./pages/AuthTokensPage";
import { BusinessSettingsPage } from "./pages/BusinessSettingsPage";
import { ChannelsPage } from "./pages/ChannelsPage";
import { ProductsPage } from "./pages/ProductsPage";
import { UsersPage } from "./pages/UsersPage";
import { MyCustomersPage } from "./pages/MyCustomersPage";
import { MyDealsPage } from "./pages/MyDealsPage";
import { DealsPage } from "./pages/DealsPage";
import { DealCommissionsPage } from "./pages/DealCommissionsPage";
import { PayoutBatchesPage } from "./pages/PayoutBatchesPage";
import { PayoutBatchDetailPage } from "./pages/PayoutBatchDetailPage";
import { DeliveriesPage } from "./pages/DeliveriesPage";
import { DeliveryDetailPage } from "./pages/DeliveryDetailPage";
import { DeliveryGanttPage } from "./pages/DeliveryGanttPage";
import { DeliveryMatrixPage } from "./pages/DeliveryMatrixPage";
import { DeliveryCirclePage } from "./pages/DeliveryCirclePage";
import { DeliveryTypesPage } from "./pages/DeliveryTypesPage";
import { EntitlementsPage } from "./pages/EntitlementsPage";
import { LibraryPage } from "./pages/LibraryPage";
import { MaterialsPage } from "./pages/MaterialsPage";
import { MaterialEditPage } from "./pages/MaterialEditPage";
import { CopywritingPage } from "./pages/CopywritingPage";
import { InsightsPivotPage } from "./pages/InsightsPivotPage";
import { InsightsGeoPage } from "./pages/InsightsGeoPage";
import { InsightsLadderPage } from "./pages/InsightsLadderPage";
import { InsightsIntentPage } from "./pages/InsightsIntentPage";
import { InsightsGuardPage } from "./pages/InsightsGuardPage";
import { InsightsMatchPage } from "./pages/InsightsMatchPage";
import { InsightsTopicsPage } from "./pages/InsightsTopicsPage";

/** 未登录访问受保护页 → /login；等待 /auth/me 时显示占位 */
function RequireAuth() {
  const { me, isLoading } = useAuth();
  if (isLoading) return <div className="page-loading">加载中…</div>;
  if (!me) return <Navigate to="/login" replace />;
  return <AppLayout />;
}

/** 落地页：homePath 统一推导（customers 优先，否则第一张可看菜单页）；pages 为空 → 占位兜底 */
function HomeRedirect() {
  const { me } = useAuth();
  const target = homePath(me?.pages ?? []);
  if (target === null) return <NoPagesPlaceholder />;
  return <Navigate to={target} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route path="/" element={<HomeRedirect />} />
        <Route
          path="/my/customers"
          element={
            <PageGuard pageKey="my-customers">
              <MyCustomersPage />
            </PageGuard>
          }
        />
        <Route
          path="/my/deals"
          element={
            <PageGuard pageKey="my-deals">
              <MyDealsPage />
            </PageGuard>
          }
        />
        <Route
          path="/customers"
          element={
            <PageGuard pageKey="customers">
              <CustomersPage />
            </PageGuard>
          }
        />
        <Route
          path="/customers/:id"
          element={
            <PageGuard pageKey="customer-overview">
              <CustomerOverviewPage />
            </PageGuard>
          }
        />
        <Route
          path="/settings"
          element={
            <PageGuard pageKey="settings">
              <SettingsPage />
            </PageGuard>
          }
        />
        <Route
          path="/tokens"
          element={
            <PageGuard pageKey="auth-tokens">
              <AuthTokensPage />
            </PageGuard>
          }
        />
        <Route
          path="/business-settings"
          element={
            <PageGuard pageKey="business-settings">
              <BusinessSettingsPage />
            </PageGuard>
          }
        />
        <Route
          path="/channels"
          element={
            <PageGuard pageKey="channels">
              <ChannelsPage />
            </PageGuard>
          }
        />
        <Route
          path="/products"
          element={
            <PageGuard pageKey="products">
              <ProductsPage />
            </PageGuard>
          }
        />
        <Route
          path="/deals"
          element={
            <PageGuard pageKey="deals">
              <DealsPage />
            </PageGuard>
          }
        />
        <Route
          path="/deals/commissions"
          element={
            <PageGuard pageKey="deal-commissions">
              <DealCommissionsPage />
            </PageGuard>
          }
        />
        <Route
          path="/deals/payout-batches"
          element={
            <PageGuard pageKey="deal-payout-batches">
              <PayoutBatchesPage />
            </PageGuard>
          }
        />
        <Route
          path="/deals/payout-batches/:id"
          element={
            <PageGuard pageKey="deal-payout-batch-detail">
              <PayoutBatchDetailPage />
            </PageGuard>
          }
        />
        <Route
          path="/deliveries"
          element={
            <PageGuard pageKey="deliveries">
              <DeliveriesPage />
            </PageGuard>
          }
        />
        <Route
          path="/deliveries/:id"
          element={
            <PageGuard pageKey="delivery-detail">
              <DeliveryDetailPage />
            </PageGuard>
          }
        />
        <Route
          path="/deliveries/:id/circle"
          element={
            <PageGuard pageKey="delivery-circle">
              <DeliveryCirclePage />
            </PageGuard>
          }
        />
        <Route
          path="/deliveries/:id/gantt"
          element={
            <PageGuard pageKey="delivery-gantt">
              <DeliveryGanttPage />
            </PageGuard>
          }
        />
        <Route
          path="/deliveries/:id/matrix"
          element={
            <PageGuard pageKey="delivery-matrix">
              <DeliveryMatrixPage />
            </PageGuard>
          }
        />
        <Route
          path="/materials"
          element={
            <PageGuard pageKey="materials">
              <MaterialsPage />
            </PageGuard>
          }
        />
        <Route
          path="/library"
          element={
            <PageGuard pageKey="library">
              <LibraryPage />
            </PageGuard>
          }
        />
        <Route
          path="/materials/:id/edit"
          element={
            <PageGuard pageKey="material-edit">
              <MaterialEditPage />
            </PageGuard>
          }
        />
        <Route
          path="/copywriting"
          element={
            <PageGuard pageKey="copywriting">
              <CopywritingPage />
            </PageGuard>
          }
        />
        <Route
          path="/insights"
          element={
            <PageGuard pageKey="insights">
              <InsightsPivotPage />
            </PageGuard>
          }
        />
        <Route
          path="/insights/geo"
          element={
            <PageGuard pageKey="insights-geo">
              <InsightsGeoPage />
            </PageGuard>
          }
        />
        <Route
          path="/insights/ladder"
          element={
            <PageGuard pageKey="insights-ladder">
              <InsightsLadderPage />
            </PageGuard>
          }
        />
        <Route
          path="/insights/intent"
          element={
            <PageGuard pageKey="insights-intent">
              <InsightsIntentPage />
            </PageGuard>
          }
        />
        <Route
          path="/insights/guard"
          element={
            <PageGuard pageKey="insights-guard">
              <InsightsGuardPage />
            </PageGuard>
          }
        />
        <Route
          path="/insights/match"
          element={
            <PageGuard pageKey="insights-match">
              <InsightsMatchPage />
            </PageGuard>
          }
        />
        <Route
          path="/insights/topics"
          element={
            <PageGuard pageKey="insights-topics">
              <InsightsTopicsPage />
            </PageGuard>
          }
        />
        <Route
          path="/entitlements"
          element={
            <PageGuard pageKey="entitlements">
              <EntitlementsPage />
            </PageGuard>
          }
        />
        <Route
          path="/delivery-types"
          element={
            <PageGuard pageKey="delivery-types">
              <DeliveryTypesPage />
            </PageGuard>
          }
        />
        <Route
          path="/users"
          element={
            <PageGuard pageKey="users">
              <UsersPage />
            </PageGuard>
          }
        />
        <Route path="*" element={<HomeRedirect />} />
      </Route>
    </Routes>
  );
}
