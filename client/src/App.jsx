import React, { useState, Suspense, lazy } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import Navbar from './components/common/Navbar';
import Sidebar from './components/common/Sidebar';
import {
  useBackHandler,
  wasBackConsumedByOverlay,
  pushTabHistoryState,
  replaceTabHistoryState
} from './utils/backNavigation';

// Lightweight fallback spinner for code-split lazy routes
const PageLoader = () => (
  <div style={{
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '50vh',
    width: '100%',
    color: '#64748b',
    gap: '12px'
  }}>
    <div style={{
      width: '32px',
      height: '32px',
      border: '3px solid #e2e8f0',
      borderTopColor: '#0054a6',
      borderRadius: '50%',
      animation: 'spin 0.6s linear infinite'
    }} />
    <style>{`
      @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
    `}</style>
  </div>
);

// Auth Pages (Lazy-loaded)
const Login = lazy(() => import('./pages/auth/Login'));
const RegisterAdmin = lazy(() => import('./pages/auth/RegisterAdmin'));

// Admin Pages (Lazy-loaded)
const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard'));
const CustomersPage = lazy(() => import('./pages/admin/CustomersPage'));
const DeliveryBoysPage = lazy(() => import('./pages/admin/DeliveryBoysPage'));
const DeliveriesPage = lazy(() => import('./pages/admin/DeliveriesPage'));
const DailyRequirementsPage = lazy(() => import('./pages/admin/DailyRequirementsPage'));
const BillsPage = lazy(() => import('./pages/admin/BillsPage'));
const MonthlyBillGeneratePage = lazy(() => import('./pages/admin/MonthlyBillGeneratePage'));
const PaymentsPage = lazy(() => import('./pages/admin/PaymentsPage'));
const ExpensesPage = lazy(() => import('./pages/admin/ExpensesPage'));
const PortalRequestsPage = lazy(() => import('./pages/admin/PortalRequestsPage'));
const ProductsPage = lazy(() => import('./pages/admin/ProductsPage'));
const ReportsPage = lazy(() => import('./pages/admin/ReportsPage'));
const AdminProfilePage = lazy(() => import('./pages/admin/AdminProfilePage'));
const SettingsPage = lazy(() => import('./pages/admin/SettingsPage'));
const ZonesPage = lazy(() => import('./pages/admin/ZonesPage'));
const RoutesPage = lazy(() => import('./pages/admin/RoutesPage'));
const CouponsPage = lazy(() => import('./pages/admin/CouponsPage'));
const DeliveryCalendarPage = lazy(() => import('./pages/admin/DeliveryCalendarPage'));
const DailyIndentPage = lazy(() => import('./pages/admin/DailyIndentPage'));

// Delivery Boy Pages (Lazy-loaded)
const DeliveryBoyDashboard = lazy(() => import('./pages/delivery/DeliveryBoyDashboard'));
const DeliveryBoyDeliveries = lazy(() => import('./pages/delivery/DeliveryBoyDeliveries'));
const DeliveryBoyCustomers = lazy(() => import('./pages/delivery/DeliveryBoyCustomers'));
const DeliveryBoyHistory = lazy(() => import('./pages/delivery/DeliveryBoyHistory'));
const DeliveryBoyProfile = lazy(() => import('./pages/delivery/DeliveryBoyProfile'));

// Public Customer Delivery & Statement View (Lazy-loaded)
const CustomerStatementView = lazy(() => import('./pages/public/CustomerStatementView'));

import {
  LayoutDashboard,
  Users,
  PackageCheck,
  Receipt,
  UserCheck,
  RefreshCw
} from 'lucide-react';

const VALID_ADMIN_TABS = [
  'dashboard', 'customers', 'delivery-boys', 'deliveries', 'calendar', 'routes', 'zones',
  'daily-requirements', 'daily-indent', 'bills', 'monthly-bill-generate', 'coupons', 'payments',
  'expenses', 'products', 'portal-requests', 'reports', 'profile', 'settings'
];

const VALID_DELIVERY_TABS = [
  'dashboard', 'deliveries', 'calendar', 'zones', 'customers', 'history', 'profile'
];

function getStoredTab(role) {
  try {
    const hash = window.location.hash.replace(/^#\/?/, '').trim();
    const saved = sessionStorage.getItem('nandini_current_tab') || localStorage.getItem('nandini_current_tab');
    const candidate = hash || saved;
    if (candidate) {
      if (role === 'DELIVERY_BOY' && VALID_DELIVERY_TABS.includes(candidate)) {
        return candidate;
      }
      if (role === 'ADMIN' && VALID_ADMIN_TABS.includes(candidate)) {
        return candidate;
      }
      if (!role && (VALID_ADMIN_TABS.includes(candidate) || VALID_DELIVERY_TABS.includes(candidate))) {
        return candidate;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 'dashboard';
}

function isPublicStatementRoute() {
  try {
    const rawHash = (window.location.hash || '').toLowerCase();
    const hash = rawHash.replace(/^#\/?/, '#');
    const path = (window.location.pathname || '').toLowerCase();
    return (
      hash.startsWith('#statement') ||
      hash.startsWith('#orders') ||
      hash.startsWith('#my-orders') ||
      hash.startsWith('#portal') ||
      path.startsWith('/statement') ||
      path.startsWith('/orders') ||
      path.startsWith('/my-orders') ||
      path.startsWith('/portal')
    );
  } catch {
    return false;
  }
}

function MainApplication() {
  const { user, loading, hasAdmin } = useAuth();
  const [authView, setAuthView] = useState('LOGIN'); // 'LOGIN' | 'REGISTER_ADMIN'
  const [currentTab, setCurrentTab] = useState(() => getStoredTab());
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [navParams, setNavParams] = useState({});
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 768 : false
  );

  React.useEffect(() => {
    const onResize = () => setIsMobileViewport(window.innerWidth <= 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Close mobile sidebar drawer on browser/device Back
  useBackHandler(sidebarOpen && isMobileViewport, () => setSidebarOpen(false));

  const handleNavigate = (tabId, params = {}) => {
    const isSameTab = tabId === currentTab;
    setCurrentTab(tabId);
    setNavParams(params);
    try {
      sessionStorage.setItem('nandini_current_tab', tabId);
      if (isSameTab) {
        replaceTabHistoryState(tabId, params);
      } else {
        pushTabHistoryState(tabId, params);
      }
    } catch {
      // Ignore storage errors
    }
  };

  // Synchronize on browser back/forward buttons or hash change
  React.useEffect(() => {
    const syncTabFromLocation = (event) => {
      if (isPublicStatementRoute()) return;
      if (wasBackConsumedByOverlay()) return;
      const stateTab = event?.state?.__nandiniTab;
      const hash = (stateTab || window.location.hash.replace(/^#\/?/, '').trim());
      if (hash && hash !== currentTab) {
        setCurrentTab(hash);
        if (event?.state?.navParams) {
          setNavParams(event.state.navParams);
        }
        try {
          sessionStorage.setItem('nandini_current_tab', hash);
        } catch {}
      }
    };
    window.addEventListener('popstate', syncTabFromLocation);
    window.addEventListener('hashchange', syncTabFromLocation);
    return () => {
      window.removeEventListener('popstate', syncTabFromLocation);
      window.removeEventListener('hashchange', syncTabFromLocation);
    };
  }, [currentTab]);

  // Validate active tab on user load and synchronize initial address bar entry
  React.useEffect(() => {
    if (isPublicStatementRoute()) return;
    if (user && currentTab) {
      if (user.role === 'DELIVERY_BOY' && !VALID_DELIVERY_TABS.includes(currentTab)) {
        setCurrentTab('dashboard');
        replaceTabHistoryState('dashboard', {}, true);
        return;
      }
      if (!window.history.state?.__nandiniTab || window.location.hash !== `#${currentTab}`) {
        replaceTabHistoryState(currentTab, {}, true);
      }
      try {
        sessionStorage.setItem('nandini_current_tab', currentTab);
      } catch {}
    }
  }, [user]);

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#000000', color: '#ffffff' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
          <RefreshCw size={36} className="spin" color="var(--primary)" />
          <span style={{ fontWeight: '700', color: '#94a3b8' }}>Connecting to Nandini Live Database...</span>
        </div>
      </div>
    );
  }

  // If not logged in
  if (!user) {
    return (
      <Suspense fallback={<PageLoader />}>
        {!hasAdmin || authView === 'REGISTER_ADMIN' ? (
          <RegisterAdmin onGoToLogin={() => setAuthView('LOGIN')} />
        ) : (
          <Login onGoToRegister={() => setAuthView('REGISTER_ADMIN')} />
        )}
      </Suspense>
    );
  }

  // Render Admin View
  const renderAdminContent = () => {
    switch (currentTab) {
      case 'dashboard':
        return <AdminDashboard onNavigate={handleNavigate} />;
      case 'customers':
        return <CustomersPage initialOpenAdd={navParams.openAdd} />;
      case 'delivery-boys':
        return <DeliveryBoysPage initialOpenAdd={navParams.openAdd} />;
      case 'deliveries':
        return <DeliveriesPage />;
      case 'calendar':
        return <DeliveryCalendarPage />;
      case 'routes':
        return <RoutesPage onNavigate={handleNavigate} />;
      case 'zones':
        return <ZonesPage onNavigate={handleNavigate} />;
      case 'daily-requirements':
        return <DailyRequirementsPage />;
      case 'daily-indent':
        return <DailyIndentPage />;
      case 'bills':
        return <BillsPage />;
      case 'monthly-bill-generate':
        return <MonthlyBillGeneratePage initialCustomerId={navParams.customerId} onNavigate={handleNavigate} />;
      case 'coupons':
        return <CouponsPage onNavigate={handleNavigate} initialCustomerId={navParams.customerId} />;
      case 'payments':
        return <PaymentsPage initialOpenAdd={navParams.openAdd} />;
      case 'expenses':
        return <ExpensesPage initialOpenAdd={navParams.openAdd} />;
      case 'products':
        return <ProductsPage initialOpenAdd={navParams.openAdd} />;
      case 'portal-requests':
        return <PortalRequestsPage />;
      case 'reports':
        return <ReportsPage />;
      case 'profile':
        return <AdminProfilePage />;
      case 'settings':
        return <SettingsPage />;
      default:
        return <AdminDashboard onNavigate={handleNavigate} />;
    }
  };

  // Render Delivery Boy View
  const renderDeliveryContent = () => {
    switch (currentTab) {
      case 'dashboard':
        return <DeliveryBoyDashboard onNavigate={handleNavigate} />;
      case 'deliveries':
        return <DeliveryBoyDeliveries />;
      case 'calendar':
        return <DeliveryCalendarPage />;
      case 'zones':
        return <ZonesPage onNavigate={handleNavigate} />;
      case 'customers':
        return <DeliveryBoyCustomers />;
      case 'history':
        return <DeliveryBoyHistory />;
      case 'profile':
        return <DeliveryBoyProfile />;
      default:
        return <DeliveryBoyDashboard onNavigate={handleNavigate} />;
    }
  };

  return (
    <div className={`app-container ${sidebarOpen ? 'sidebar-open' : ''}`}>
      {/* Sidebar (Desktop & Mobile Drawer) */}
      <Sidebar
        currentTab={currentTab}
        setCurrentTab={handleNavigate}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      {/* Main Screen Wrapper */}
      <div className="main-content">
        <Navbar onToggleSidebar={() => setSidebarOpen(!sidebarOpen)} />
        <main style={{ flex: 1 }}>
          <Suspense fallback={<PageLoader />}>
            {user.role === 'ADMIN' ? renderAdminContent() : renderDeliveryContent()}
          </Suspense>
        </main>

        {/* Mobile Bottom Navigation Bar */}
        <div className="mobile-nav">
          {user.role === 'ADMIN' ? (
            <>
              <button
                className={`mobile-nav-item ${currentTab === 'dashboard' ? 'active' : ''}`}
                onClick={() => handleNavigate('dashboard')}
              >
                <LayoutDashboard size={20} />
                <span>Dashboard</span>
              </button>
              <button
                className={`mobile-nav-item ${currentTab === 'deliveries' ? 'active' : ''}`}
                onClick={() => handleNavigate('deliveries')}
              >
                <PackageCheck size={20} />
                <span>Deliveries</span>
              </button>
              <button
                className={`mobile-nav-item ${currentTab === 'customers' ? 'active' : ''}`}
                onClick={() => handleNavigate('customers')}
              >
                <Users size={20} />
                <span>Customers</span>
              </button>
              <button
                className={`mobile-nav-item ${currentTab === 'bills' ? 'active' : ''}`}
                onClick={() => handleNavigate('bills')}
              >
                <Receipt size={20} />
                <span>Bills</span>
              </button>
              <button
                className={`mobile-nav-item ${currentTab === 'profile' ? 'active' : ''}`}
                onClick={() => handleNavigate('profile')}
              >
                <UserCheck size={20} />
                <span>Profile</span>
              </button>
            </>
          ) : (
            <>
              <button
                className={`mobile-nav-item ${currentTab === 'dashboard' ? 'active' : ''}`}
                onClick={() => handleNavigate('dashboard')}
              >
                <LayoutDashboard size={20} />
                <span>Home</span>
              </button>
              <button
                className={`mobile-nav-item ${currentTab === 'deliveries' ? 'active' : ''}`}
                onClick={() => handleNavigate('deliveries')}
              >
                <PackageCheck size={20} />
                <span>Deliveries</span>
              </button>
              <button
                className={`mobile-nav-item ${currentTab === 'customers' ? 'active' : ''}`}
                onClick={() => handleNavigate('customers')}
              >
                <Users size={20} />
                <span>Customers</span>
              </button>
              <button
                className={`mobile-nav-item ${currentTab === 'profile' ? 'active' : ''}`}
                onClick={() => handleNavigate('profile')}
              >
                <UserCheck size={20} />
                <span>Profile</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [isPublic, setIsPublic] = useState(() => isPublicStatementRoute());

  React.useEffect(() => {
    const onLocationChange = () => {
      setIsPublic(isPublicStatementRoute());
    };
    window.addEventListener('hashchange', onLocationChange);
    window.addEventListener('popstate', onLocationChange);
    return () => {
      window.removeEventListener('hashchange', onLocationChange);
      window.removeEventListener('popstate', onLocationChange);
    };
  }, []);

  if (isPublic) {
    return (
      <Suspense fallback={<PageLoader />}>
        <CustomerStatementView />
      </Suspense>
    );
  }

  return (
    <AuthProvider>
      <MainApplication />
    </AuthProvider>
  );
}
