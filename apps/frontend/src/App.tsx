import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { PublicCustomerLayout } from './layouts/PublicCustomerLayout.js';
import { QRScanLanding } from './pages/public/QRScanLanding.js';
import { PublicServiceHome } from './pages/public/PublicServiceHome.js';
import { OperatorPortal } from './components/OperatorPortal.js';

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<PublicCustomerLayout />}>
        <Route path="/q/:code" element={<QRScanLanding />} />
      </Route>
      <Route path="/operator" element={<OperatorPortal />} />
      <Route path="/operator/*" element={<OperatorPortal />} />
      <Route path="/*" element={<PublicServiceHome />} />
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
