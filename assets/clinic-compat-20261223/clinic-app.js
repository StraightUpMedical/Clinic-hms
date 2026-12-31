// ============================================================
// FIREBASE CONFIG — PASTE YOURS HERE
// ============================================================
const firebaseConfig = {
  apiKey: "AIzaSyBdqgqtMMSSIrrkJkJ8PFAB5D6uRHcoh3I",
  authDomain: "clinic-hms-5f0fc.firebaseapp.com",
  projectId: "clinic-hms-5f0fc",
  storageBucket: "clinic-hms-5f0fc.firebasestorage.app",
  messagingSenderId: "267448604097",
  appId: "1:267448604097:web:1ddc177783bd96d245cb40"
};
// ============================================================

firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

// ---------- PIN LOGIN ----------
let PIN_INPUT = '';
const STAFF_AUTH_API = 'https://clinic-hms-staff-auth.johnkimaninyoro.workers.dev';
async function staffAuthRequest(path, data, requireAdmin = false) {
  const headers = {
    'Content-Type': 'application/json'
  };
  if (requireAdmin) {
    if (!auth.currentUser) throw new Error('Sign in as admin again, then retry.');
    headers.Authorization = 'Bearer ' + (await auth.currentUser.getIdToken(true));
  }
  const response = await fetch(STAFF_AUTH_API + path, {
    method: 'POST',
    headers,
    body: JSON.stringify(data)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Staff sign-in service is unavailable.');
  return result;
}
async function staffWorkerLogin(pin) {
  let deviceToken;
  try {
    deviceToken = localStorage.getItem('clinicStaffDeviceToken');
  } catch (_unused) {
    throw new Error('Device storage is unavailable. Allow website data and reopen the clinic.');
  }
  if (!deviceToken) {
    const pairing = await staffAuthRequest('/pair', {});
    try {
      localStorage.setItem('clinicStaffPairCode', pairing.code);
      localStorage.setItem('clinicStaffDeviceToken', pairing.deviceToken);
    } catch (_unused2) {
      throw new Error('Cannot save device approval. Allow website data and reopen the clinic.');
    }
    throw new Error('This device needs admin approval. Pairing code: ' + pairing.code + '. Give this code to admin, then enter your PIN again.');
  }
  try {
    const result = await staffAuthRequest('/login', {
      deviceToken,
      pin
    });
    await auth.signInWithCustomToken(result.token);
    try {
      localStorage.removeItem('clinicStaffPairCode');
    } catch (_unused3) {/* Already signed in. */}
  } catch (error) {
    const code = error.message.includes('unavailable') || error.message.includes('limit') ? ' This device may still need admin approval. Pairing code: ' + (localStorage.getItem('clinicStaffPairCode') || 'request a new pairing code') + '.' : '';
    throw new Error(error.message + code);
  }
}
async function performPinSignIn(pin) {
  let doc;
  try {
    doc = await db.collection('pinCodes').doc(pin).get();
  } catch (error) {
    if (error.code !== 'permission-denied') throw error;
  }
  if (doc && doc.exists) {
    const data = doc.data();
    if (!data.email || !data.password) throw new Error('PIN not configured. Contact admin.');
    await auth.signInWithEmailAndPassword(data.email, data.password);
    return;
  }
  await staffWorkerLogin(pin);
}

// ---------- GLOBAL STATE ----------
let CURRENT_USER = null;
let CURRENT_VIEW = 'dashboard';
let startupCache = Promise.resolve();
let startupPatients = null;
let viewRequest = 0;
let CACHE = {
  patients: [],
  drugs: [],
  labTests: [],
  radiologyTests: []
};

// ---------- AUTH ----------
function doLogin() {
  const email = document.getElementById('loginEmail').value.trim();
  const pass = document.getElementById('loginPassword').value;
  const err = document.getElementById('loginError');
  err.classList.add('hidden');
  auth.signInWithEmailAndPassword(email, pass).catch(e => {
    err.textContent = e.message;
    err.classList.remove('hidden');
  });
}
function doLogout() {
  auth.signOut();
}
async function readStaffProfile(user) {
  var _auth$currentUser;
  const ref = db.collection('users').doc(user.uid);
  const current = await ref.get({
    source: 'server'
  });
  if (current.exists) return current.data();
  if (((_auth$currentUser = auth.currentUser) === null || _auth$currentUser === void 0 ? void 0 : _auth$currentUser.uid) !== user.uid) return null;

  // Recheck before onboarding so a concurrent role assignment wins.
  return db.runTransaction(async transaction => {
    var _auth$currentUser2;
    const latest = await transaction.get(ref);
    if (latest.exists) return latest.data();
    if (((_auth$currentUser2 = auth.currentUser) === null || _auth$currentUser2 === void 0 ? void 0 : _auth$currentUser2.uid) !== user.uid) return null;
    const profile = {
      email: user.email || '',
      name: user.email || '',
      role: 'pending'
    };
    transaction.set(ref, profile);
    return profile;
  });
}
let authRequest = 0;
auth.onAuthStateChanged(async user => {
  var _auth$currentUser4;
  const request = ++authRequest;
  if (!user) {
    CURRENT_USER = null;
    ++viewRequest;
    pinProgress();
    document.getElementById('loginScreen').classList.remove('hidden');
    document.getElementById('appScreen').classList.add('hidden');
    return;
  }
  let profile;
  try {
    profile = await readStaffProfile(user);
  } catch (error) {
    var _auth$currentUser3;
    if (request !== authRequest || ((_auth$currentUser3 = auth.currentUser) === null || _auth$currentUser3 === void 0 ? void 0 : _auth$currentUser3.uid) !== user.uid) return;
    console.error('Staff profile could not load:', error);
    await auth.signOut();
    pinProgress();
    pinShowError('Could not open your staff profile. Try again.');
    return;
  }
  if (!profile || request !== authRequest || ((_auth$currentUser4 = auth.currentUser) === null || _auth$currentUser4 === void 0 ? void 0 : _auth$currentUser4.uid) !== user.uid) return;
  pinProgress();
  CURRENT_USER = {
    ...profile,
    uid: user.uid,
    email: user.email || profile.email || ''
  };
  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('appScreen').classList.remove('hidden');
  document.getElementById('currentUser').textContent = CURRENT_USER.name || CURRENT_USER.email;
  document.getElementById('currentRole').textContent = CURRENT_USER.role;
  if (CURRENT_USER.role === 'pending') {
    document.getElementById('navTabs').replaceChildren();
    document.getElementById('mainContent').innerHTML = '<div class="card p-6 text-center"><h2 class="text-xl font-bold mb-2">Account Pending</h2>' + '<p class="text-gray-600">Your account is created but no role has been assigned yet. ' + 'Ask the admin to assign you a role in Firebase Console → Firestore → users → your UID.</p></div>';
    return;
  }
  if (CURRENT_USER.role === 'finance') {
    // Finance accounts use their own restricted view; do not load the clinic cache.
    CACHE = {
      patients: [],
      drugs: [],
      labTests: [],
      radiologyTests: []
    };
    startupPatients = Promise.resolve({
      docs: []
    });
    startupCache = Promise.resolve();
    buildNav();
    renderView('contracts');
    return;
  }
  CACHE = {
    patients: [],
    drugs: [],
    labTests: [],
    radiologyTests: []
  };
  const sessionCache = CACHE;
  startupPatients = queryCachedPatients().then(result => {
    sessionCache.patients = result.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
    return result;
  });
  startupCache = loadCache(startupPatients);
  buildNav();
  renderView('dashboard');
});

// ---------- NAVIGATION ----------
const NAV_ITEMS = [{
  key: 'dashboard',
  label: 'Dashboard',
  roles: ['admin', 'doctor', 'nurse', 'lab', 'radiology', 'radio', 'pharmacy', 'reception', 'cashier', 'ortho', 'orthopedics']
}, {
  key: 'patients',
  label: 'Patients',
  roles: ['admin', 'doctor', 'nurse', 'lab', 'radiology', 'radio', 'pharmacy', 'reception', 'cashier']
}, {
  key: 'appointments',
  label: 'Appointments',
  roles: ['admin', 'doctor', 'nurse', 'reception', 'cashier']
}, {
  key: 'queue',
  label: 'Queue',
  roles: ['admin', 'doctor', 'nurse', 'reception', 'cashier']
}, {
  key: 'nurse',
  label: 'Nurse / Triage',
  roles: ['admin', 'nurse', 'doctor']
}, {
  key: 'consultation',
  label: 'Consultation',
  roles: ['admin', 'doctor']
}, {
  key: 'referral',
  label: 'Referral',
  roles: ['admin', 'doctor']
}, {
  key: 'lab',
  label: 'Laboratory',
  roles: ['admin', 'lab', 'doctor', 'nurse']
}, {
  key: 'radiology',
  label: 'Radiology',
  roles: ['admin', 'radiology', 'radio', 'doctor']
}, {
  key: 'pharmacy',
  label: 'Pharmacy',
  roles: ['admin', 'pharmacy', 'doctor']
}, {
  key: 'stockReceipts',
  label: 'Stock Receipts',
  roles: ['admin', 'finance', 'pharmacy']
}, {
  key: 'stockRequests',
  label: 'Restock Requests',
  roles: ['admin', 'finance', 'doctor', 'nurse', 'lab', 'radiology', 'radio', 'pharmacy', 'reception', 'cashier', 'ortho', 'orthopedics']
}, {
  key: 'supplies',
  label: 'Supplies',
  roles: ['admin', 'doctor', 'nurse', 'lab', 'radiology', 'radio', 'pharmacy', 'reception', 'cashier', 'ortho', 'orthopedics']
}, {
  key: 'orthopedics',
  label: 'Orthopedics',
  roles: ['admin', 'doctor', 'ortho', 'orthopedics']
}, {
  key: 'payments',
  label: 'Payments',
  roles: ['admin', 'cashier', 'reception', 'finance']
}, {
  key: 'invoices',
  label: 'Invoices',
  roles: ['admin', 'cashier', 'reception', 'finance']
}, {
  key: 'reports',
  label: 'Reports',
  roles: ['admin', 'doctor', 'cashier']
}, {
  key: 'sawyers',
  label: 'Sawyers',
  roles: ['admin', 'doctor', 'nurse', 'lab', 'radiology', 'pharmacy', 'reception', 'cashier']
}, {
  key: 'sumGirls',
  label: 'SUM Children Home Girls',
  roles: ['admin', 'doctor', 'nurse', 'lab', 'radiology', 'pharmacy', 'reception', 'cashier']
}, {
  key: 'contracts',
  label: 'Contract Patients',
  roles: ['admin', 'doctor', 'nurse', 'lab', 'radiology', 'pharmacy', 'reception', 'cashier', 'finance']
}, {
  key: 'dailyFinancialReports',
  label: 'Daily Financial Reports',
  roles: ['admin', 'finance']
}, {
  key: 'mission',
  label: 'Mission Employees & Students',
  roles: ['admin', 'doctor', 'nurse', 'lab', 'radiology', 'pharmacy', 'reception', 'cashier']
}, {
  key: 'admin',
  label: 'Admin',
  roles: ['admin']
}];
function buildNav() {
  const nav = document.getElementById('navTabs');
  const allowed = NAV_ITEMS.filter(item => item.roles.includes(CURRENT_USER.role));
  const groups = [{
    label: 'Overview',
    keys: ['dashboard']
  }, {
    label: 'Patient flow',
    keys: ['patients', 'appointments', 'queue']
  }, {
    label: 'Clinical care',
    keys: ['nurse', 'consultation', 'referral']
  }, {
    label: 'Departments',
    keys: ['lab', 'radiology', 'pharmacy', 'supplies', 'orthopedics']
  }, {
    label: 'Finance',
    keys: ['payments', 'invoices', 'reports', 'dailyFinancialReports', 'contracts', 'stockReceipts', 'stockRequests']
  }, {
    label: 'Special clinics',
    keys: ['sawyers', 'sumGirls', 'mission']
  }, {
    label: 'Administration',
    keys: ['admin']
  }];
  nav.innerHTML = `
    <div class="nav-toolbar">
      <button id="navMenuToggle" class="nav-menu-toggle" type="button" aria-expanded="false" aria-controls="navMenuPanel" onclick="toggleNavMenu()">
        <span aria-hidden="true">☰</span><span>Pages</span><span class="nav-menu-current" id="navCurrentLabel">Dashboard</span><span aria-hidden="true">▾</span>
      </button>
      <span class="nav-menu-hint">Choose a page by workflow or department</span>
    </div>
    <div id="navMenuPanel" class="nav-menu-panel hidden">
      ${groups.map(group => {
    const items = allowed.filter(item => group.keys.includes(item.key));
    if (!items.length) return '';
    return `<section class="nav-menu-group"><h3>${esc(group.label)}</h3>${items.map(item => {
      const label = item.key === 'contracts' && CURRENT_USER.role === 'finance' ? 'Finance' : item.label;
      return `<button type="button" class="nav-item" data-key="${item.key}" onclick="navigateFromMenu('${item.key}')"><span>${esc(label)}</span>${item.key === 'stockRequests' ? '<span id="restockRequestBadge" class="badge bg-amber-100 text-amber-700 hidden"></span>' : ''}<span class="nav-item-check" aria-hidden="true"></span></button>`;
    }).join('')}</section>`;
  }).join('')}
    </div>`;
  setActiveTab(CURRENT_VIEW || 'dashboard');
  refreshRestockRequestBadge();
}
async function refreshRestockRequestBadge() {
  const badge = document.getElementById('restockRequestBadge');
  if (!badge || !['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return;
  try {
    const snap = await db.collection('stockRequests').where('status', '==', 'pending').get();
    badge.textContent = String(snap.size);
    badge.classList.toggle('hidden', snap.empty);
  } catch (error) {
    console.warn('Restock request count could not be loaded.');
  }
}
function toggleNavMenu() {
  const panel = document.getElementById('navMenuPanel');
  const toggle = document.getElementById('navMenuToggle');
  if (!panel || !toggle) return;
  const open = panel.classList.toggle('hidden') === false;
  toggle.setAttribute('aria-expanded', String(open));
}
function closeNavMenu() {
  const panel = document.getElementById('navMenuPanel');
  const toggle = document.getElementById('navMenuToggle');
  if (panel) panel.classList.add('hidden');
  if (toggle) toggle.setAttribute('aria-expanded', 'false');
}
function navigateFromMenu(key) {
  closeNavMenu();
  renderView(key);
}
function setActiveTab(key) {
  const current = NAV_ITEMS.find(item => item.key === key);
  const label = (current === null || current === void 0 ? void 0 : current.key) === 'contracts' && (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) === 'finance' ? 'Finance' : (current === null || current === void 0 ? void 0 : current.label) || 'Dashboard';
  const currentLabel = document.getElementById('navCurrentLabel');
  if (currentLabel) currentLabel.textContent = label;
  document.querySelectorAll('#navTabs .nav-item').forEach(button => {
    const active = button.dataset.key === key;
    button.classList.toggle('tab-active', active);
    const check = button.querySelector('.nav-item-check');
    if (check) check.textContent = active ? 'CURRENT' : '';
  });
  closeNavMenu();
}
// ---------- CACHE ----------
function queryCachedPatients() {
  return db.collection('patients').orderBy('createdAt', 'desc').limit(500).get();
}
async function loadCache(patientsRead = queryCachedPatients()) {
  const cache = CACHE;
  try {
    const [pSnap, dSnap, lSnap, rSnap, tSnap, iSnap] = await Promise.all([patientsRead, db.collection('drugs').orderBy('name').get(), db.collection('labTests').orderBy('name').get(), db.collection('radiologyTests').orderBy('name').get(), db.collection('rxTemplates').orderBy('name').get(), db.collection('drugInteractions').get()]);
    cache.patients = pSnap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));
    cache.drugs = dSnap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));
    cache.labTests = lSnap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));
    cache.radiologyTests = rSnap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));
    cache.rxTemplates = tSnap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));
    cache.drugInteractions = iSnap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));
  } catch (e) {
    console.error('Cache load error:', e);
  }
}
async function refreshPatients() {
  const snap = await db.collection('patients').orderBy('createdAt', 'desc').limit(500).get();
  CACHE.patients = snap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
}

// ---------- UTILITIES ----------
function el(html) {
  const d = document.createElement('div');
  d.innerHTML = html.trim();
  return d.firstChild;
}
function esc(s) {
  return String(s !== null && s !== void 0 ? s : '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[c]);
}
function fmtDate(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleDateString('en-GB') + ' ' + d.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit'
  });
}
function todayStr() {
  return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
function toast(msg, type = 'info') {
  const colors = {
    info: 'bg-blue-600',
    success: 'bg-green-600',
    error: 'bg-red-600'
  };
  const t = el(`<div class="fixed top-4 right-4 ${colors[type]} text-white px-4 py-2 rounded shadow-lg z-50">${esc(msg)}</div>`);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3000);
}
let clinicModalReturnFocus = null;
let clinicAttachmentUrl = null;
function releaseClinicAttachment() {
  if (clinicAttachmentUrl) URL.revokeObjectURL(clinicAttachmentUrl);
  clinicAttachmentUrl = null;
}
function focusClinicElement(element) {
  if (!element || !element.isConnected) return;
  try {
    element.focus({
      preventScroll: true
    });
  } catch (error) {
    element.focus();
  }
}
function openModal(html, size = 'max-w-3xl') {
  const root = document.getElementById('modalRoot');
  if (!root.firstElementChild) clinicModalReturnFocus = document.activeElement;
  releaseClinicAttachment();
  root.innerHTML = '<div class="modal-bg" onclick="if(event.target===this)closeModal()">' + '<div class="modal ' + size + '" role="dialog" aria-modal="true" aria-label="Clinic dialog" tabindex="-1">' + html + '</div></div>';
  document.body.classList.add('clinic-modal-open');
  focusClinicElement(root.querySelector('.modal'));
}
function closeModal() {
  document.getElementById('modalRoot').innerHTML = '';
  document.body.classList.remove('clinic-modal-open');
  releaseClinicAttachment();
  focusClinicElement(clinicModalReturnFocus);
  clinicModalReturnFocus = null;
}
function updateClinicViewport() {
  const viewport = window.visualViewport;
  const root = document.documentElement;
  if (!viewport || viewport.scale > 1.05) {
    root.style.removeProperty('--clinic-viewport-height');
    root.style.removeProperty('--clinic-viewport-top');
    return;
  }
  root.style.setProperty('--clinic-viewport-height', Math.round(viewport.height) + 'px');
  root.style.setProperty('--clinic-viewport-top', Math.max(0, Math.round(viewport.offsetTop)) + 'px');
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', updateClinicViewport, {
    passive: true
  });
  window.visualViewport.addEventListener('scroll', updateClinicViewport, {
    passive: true
  });
  updateClinicViewport();
}
document.addEventListener('keydown', function (event) {
  const preview = document.querySelector('.clinic-print-shell');
  const modal = document.querySelector('#modalRoot .modal');
  const dialog = preview || modal;
  if (!dialog) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    if (preview) closeClinicPrintPreview();else closeModal();
    return;
  }
  if (event.key !== 'Tab') return;
  const controls = Array.from(dialog.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')).filter(element => element.getClientRects().length);
  if (!controls.length) {
    event.preventDefault();
    focusClinicElement(dialog);
    return;
  }
  if (event.shiftKey && (document.activeElement === controls[0] || document.activeElement === dialog)) {
    event.preventDefault();
    focusClinicElement(controls[controls.length - 1]);
  } else if (!event.shiftKey && document.activeElement === controls[controls.length - 1]) {
    event.preventDefault();
    focusClinicElement(controls[0]);
  }
});
function patientName(p) {
  return `${p.firstName || ''} ${p.lastName || ''}`.trim() || p.number || p.id;
}

// ---------- VIEW ROUTER ----------
async function renderView(key) {
  if ((CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) === 'finance' && !['contracts', 'payments', 'invoices', 'dailyFinancialReports', 'stockReceipts', 'stockRequests'].includes(key)) key = 'contracts';
  const request = ++viewRequest;
  CURRENT_VIEW = key;
  setActiveTab(key);
  const c = document.getElementById('mainContent');
  c.innerHTML = '<div class="text-center py-10 text-gray-500">Loading…</div>';
  try {
    if (key !== 'dashboard' && key !== 'sawyers' && key !== 'contracts' && key !== 'mission' && key !== 'dailyFinancialReports') await startupCache;
    if (request !== viewRequest) return;
    if (key === 'dashboard') await viewDashboard(c);else if (key === 'patients') await viewPatients(c);else if (key === 'appointments') await viewAppointments(c);else if (key === 'queue') await viewQueue(c);else if (key === 'nurse') await viewNurse(c);else if (key === 'consultation') await viewConsultation(c);else if (key === 'referral') await viewReferral(c);else if (key === 'lab') await viewLab(c);else if (key === 'radiology') await viewRadiology(c);else if (key === 'pharmacy') await viewPharmacy(c);else if (key === 'supplies') await viewSupplies(c);else if (key === 'orthopedics') await viewOrthopedics(c);else if (key === 'payments') await viewPayments(c);else if (key === 'invoices') await viewInvoices(c);else if (key === 'dailyFinancialReports') await viewDailyFinancialReports(c);else if (key === 'stockReceipts') await viewStockReceipts(c);else if (key === 'stockRequests') await viewStockRequests(c);else if (key === 'reports') await viewReports(c);else if (key === 'sawyers') await viewSawyers(c);else if (key === 'sumGirls') await viewSumGirls(c);else if (key === 'contracts') await viewContracts(c);else if (key === 'mission') await viewMission(c);else if (key === 'admin') await viewAdmin(c);
  } catch (e) {
    console.error(e);
    if (request === viewRequest) c.innerHTML = `<div class="card p-6 text-red-600">Error: ${esc(e.message)}</div>`;
  }
}

// ---------- SAWYERS ----------
const SAWYERS_SECTIONS = {
  appointments: {
    label: 'Appointments',
    read: ['admin', 'reception', 'doctor', 'nurse'],
    write: ['admin', 'reception']
  },
  consultations: {
    label: 'Consultations',
    read: ['admin', 'doctor', 'nurse'],
    write: ['doctor']
  },
  triage: {
    label: 'Triage and vitals',
    read: ['admin', 'doctor', 'nurse'],
    write: ['nurse', 'doctor']
  },
  laboratory: {
    label: 'Lab orders and results',
    read: ['admin', 'doctor', 'nurse', 'lab'],
    write: ['doctor', 'lab']
  },
  imaging: {
    label: 'Imaging orders and results',
    read: ['admin', 'doctor', 'nurse', 'radiology'],
    write: ['doctor', 'radiology']
  },
  prescriptions: {
    label: 'Prescriptions and dispensing',
    read: ['admin', 'doctor', 'nurse', 'pharmacy'],
    write: ['doctor', 'pharmacy']
  },
  billing: {
    label: 'Billing',
    read: ['admin', 'reception', 'cashier'],
    write: ['admin', 'reception', 'cashier']
  }
};
async function viewSawyers(container) {
  var _auth$currentUser5;
  const uid = (_auth$currentUser5 = auth.currentUser) === null || _auth$currentUser5 === void 0 ? void 0 : _auth$currentUser5.uid;
  const role = CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role;
  if (!uid || !NAV_ITEMS.find(item => item.key === 'sawyers').roles.includes(role)) return;
  const patients = db.collection('sawyers');
  const mayRegister = ['admin', 'reception', 'doctor'].includes(role);
  const panel = el(`<section class="card p-6 space-y-4">
    <h2 class="text-xl font-bold">Sawyers</h2>
    <p class="text-sm text-gray-600">Family registrations and clinic records.</p>
    <p role="status" id="sawyersStatus" class="text-sm">Loading Sawyer patients…</p>
    <label class="label">Sawyer patient <select class="input" id="sawyersPatient"><option value="">Choose a patient</option></select></label>
    ${mayRegister ? `<details open class="border rounded p-3">
      <summary class="font-semibold cursor-pointer">Register a Sawyer patient</summary>
      <form id="sawyersRegistration" class="mt-3 space-y-2">
        <label class="label">First name <input class="input" name="firstName" maxlength="100" required></label>
        <label class="label">Last name <input class="input" name="lastName" maxlength="100" required></label>
        <label class="label">Date of birth <input class="input" name="dob" type="date" max="${todayStr()}"></label>
        <button type="submit" class="btn btn-primary">Register in Sawyers</button>
      </form>
    </details>` : '<p class="border rounded p-3 text-sm text-gray-600">Patient registration is available to Admin and Reception staff.</p>'}
    <div id="sawyersDetails" class="space-y-4"></div>
  </section>`);
  container.replaceChildren(panel);
  const status = panel.querySelector('#sawyersStatus');
  const picker = panel.querySelector('#sawyersPatient');
  const details = panel.querySelector('#sawyersDetails');
  const registration = panel.querySelector('#sawyersRegistration');
  const active = () => {
    var _auth$currentUser6;
    return panel.isConnected && ((_auth$currentUser6 = auth.currentUser) === null || _auth$currentUser6 === void 0 ? void 0 : _auth$currentUser6.uid) === uid;
  };
  let selectionVersion = 0;
  async function loadPatients(selected = '') {
    const snapshot = await patients.orderBy('lastName').get({
      source: 'server'
    });
    if (!active()) return;
    picker.replaceChildren(new Option('Choose a patient', ''));
    snapshot.forEach(doc => {
      const data = doc.data();
      picker.add(new Option([data.firstName, data.lastName, data.dob].filter(Boolean).join(' '), doc.id));
    });
    picker.value = selected;
    status.textContent = snapshot.empty ? 'No Sawyer patients registered.' : '';
  }
  async function loadRecord() {
    const id = picker.value;
    const version = ++selectionVersion;
    details.replaceChildren();
    if (!id) return;
    appendProgramReportButton(details, 'sawyers', id, SAWYERS_SECTIONS, 'Sawyers');
    const sections = Object.entries(SAWYERS_SECTIONS).filter(([, section]) => section.read.includes(role));
    await Promise.all(sections.map(async ([key, section]) => {
      const records = patients.doc(id).collection(key);
      const card = el(`<section class="border rounded p-3"><h3 class="font-semibold">${section.label}</h3>
        <div class="mt-2 text-sm" aria-live="polite">Loading…</div>${section.write.includes(role) ? `
        <form class="mt-3 space-y-2"><label class="label">New entry <textarea class="input" name="note" maxlength="5000" required></textarea></label>
        <button class="btn btn-secondary" type="submit">Save entry</button><p class="text-sm" role="status"></p></form>` : ''}</section>`);
      details.append(card);
      const listing = card.querySelector('[aria-live]');
      async function refresh() {
        const snapshot = await records.orderBy('createdAt', 'desc').limit(50).get({
          source: 'server'
        });
        if (!active() || selectionVersion !== version) return;
        listing.innerHTML = snapshot.empty ? 'No entries yet.' : snapshot.docs.map(doc => {
          const item = doc.data();
          return `<article class="border-b py-2"><p class="text-xs text-gray-500">${esc(fmtDate(item.createdAt))}</p><p class="whitespace-pre-wrap">${esc(item.note)}</p></article>`;
        }).join('');
      }
      const form = card.querySelector('form');
      if (form) form.onsubmit = async event => {
        event.preventDefault();
        const button = form.querySelector('button');
        const feedback = form.querySelector('[role="status"]');
        const note = form.elements.note.value.trim();
        if (!active() || selectionVersion !== version || !note || button.disabled) return;
        button.disabled = true;
        try {
          await records.add({
            note,
            createdBy: uid,
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
          });
          form.reset();
          feedback.textContent = 'Entry saved.';
          await refresh().catch(() => {
            feedback.textContent = 'Entry saved. Reopen the patient to refresh the list.';
          });
        } catch (_unused4) {
          feedback.textContent = 'Could not save the entry. Check your permissions and connection.';
        } finally {
          button.disabled = false;
        }
      };
      await refresh().catch(() => {
        listing.textContent = 'Could not load entries.';
      });
    }));
  }
  picker.onchange = loadRecord;
  if (registration) registration.onsubmit = async event => {
    event.preventDefault();
    const button = registration.querySelector('button');
    const {
      firstName,
      lastName,
      dob
    } = Object.fromEntries(new FormData(registration));
    if (!active() || button.disabled || !firstName.trim() || !lastName.trim()) return;
    button.disabled = true;
    try {
      const ref = await patients.add({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        dob,
        createdBy: uid,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      registration.reset();
      status.textContent = 'Patient registered in Sawyers.';
      await loadPatients(ref.id).then(loadRecord).catch(() => {
        status.textContent = 'Patient registered. Reopen Sawyers to refresh.';
      });
    } catch (_unused5) {
      status.textContent = 'Could not register the patient. Check your permissions and connection.';
    } finally {
      button.disabled = false;
    }
  };
  await loadPatients().catch(() => {
    if (!active()) return;
    if (registration) registration.closest('details').hidden = true;
    picker.disabled = true;
    status.textContent = 'Sawyers records are unavailable.';
  });
}
const SUM_GIRLS_SECTIONS = {
  appointments: {
    label: 'Appointments',
    read: ['admin', 'reception', 'doctor', 'nurse'],
    write: ['admin', 'reception']
  },
  consultations: {
    label: 'Consultations',
    read: ['admin', 'doctor', 'nurse'],
    write: ['doctor']
  },
  triage: {
    label: 'Triage and vitals',
    read: ['admin', 'doctor', 'nurse'],
    write: ['nurse', 'doctor']
  },
  laboratory: {
    label: 'Lab orders and results',
    read: ['admin', 'doctor', 'nurse', 'lab'],
    write: ['doctor', 'lab']
  },
  imaging: {
    label: 'Imaging orders and results',
    read: ['admin', 'doctor', 'nurse', 'radiology'],
    write: ['doctor', 'radiology']
  },
  prescriptions: {
    label: 'Prescriptions and dispensing',
    read: ['admin', 'doctor', 'nurse', 'pharmacy'],
    write: ['doctor', 'pharmacy']
  },
  billing: {
    label: 'Billing',
    read: ['admin', 'reception', 'cashier'],
    write: ['admin', 'reception', 'cashier']
  }
};
async function viewSumGirls(container) {
  var _auth$currentUser7;
  const uid = (_auth$currentUser7 = auth.currentUser) === null || _auth$currentUser7 === void 0 ? void 0 : _auth$currentUser7.uid;
  const role = CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role;
  if (!uid || !NAV_ITEMS.find(item => item.key === 'sumGirls').roles.includes(role)) return;
  const patients = db.collection('sumGirls');
  const mayRegister = ['admin', 'reception', 'doctor'].includes(role);
  const panel = el(`<section class="card p-6 space-y-4">
    <h2 class="text-xl font-bold">SUM Children Home Girls</h2>
    <p class="text-sm text-gray-600">Family registrations and clinic records.</p>
    <p role="status" id="sumGirlsStatus" class="text-sm">Loading SUM Children Home Girls patients…</p>
    <label class="label">SUM Children Home Girls patient <select class="input" id="sumGirlsPatient"><option value="">Choose a patient</option></select></label>
    ${mayRegister ? `<details open class="border rounded p-3">
      <summary class="font-semibold cursor-pointer">Register a SUM Children Home Girls patient</summary>
      <form id="sumGirlsRegistration" class="mt-3 space-y-2">
        <label class="label">First name <input class="input" name="firstName" maxlength="100" required></label>
        <label class="label">Last name <input class="input" name="lastName" maxlength="100" required></label>
        <label class="label">Date of birth <input class="input" name="dob" type="date" max="${todayStr()}"></label>
        <button type="submit" class="btn btn-primary">Register in SUM Children Home Girls</button>
      </form>
    </details>` : '<p class="border rounded p-3 text-sm text-gray-600">Patient registration is available to Admin and Reception staff.</p>'}
    <div id="sumGirlsDetails" class="space-y-4"></div>
  </section>`);
  container.replaceChildren(panel);
  const status = panel.querySelector('#sumGirlsStatus');
  const picker = panel.querySelector('#sumGirlsPatient');
  const details = panel.querySelector('#sumGirlsDetails');
  const registration = panel.querySelector('#sumGirlsRegistration');
  const active = () => {
    var _auth$currentUser8;
    return panel.isConnected && ((_auth$currentUser8 = auth.currentUser) === null || _auth$currentUser8 === void 0 ? void 0 : _auth$currentUser8.uid) === uid;
  };
  let selectionVersion = 0;
  async function loadPatients(selected = '') {
    const snapshot = await patients.orderBy('lastName').get({
      source: 'server'
    });
    if (!active()) return;
    picker.replaceChildren(new Option('Choose a patient', ''));
    snapshot.forEach(doc => {
      const data = doc.data();
      picker.add(new Option([data.firstName, data.lastName, data.dob].filter(Boolean).join(' '), doc.id));
    });
    picker.value = selected;
    status.textContent = snapshot.empty ? 'No SUM Children Home Girls patients registered.' : '';
  }
  async function loadRecord() {
    const id = picker.value;
    const version = ++selectionVersion;
    details.replaceChildren();
    if (!id) return;
    appendProgramReportButton(details, 'sumGirls', id, SUM_GIRLS_SECTIONS, 'SUM Children Home Girls');
    const sections = Object.entries(SUM_GIRLS_SECTIONS).filter(([, section]) => section.read.includes(role));
    await Promise.all(sections.map(async ([key, section]) => {
      const records = patients.doc(id).collection(key);
      const card = el(`<section class="border rounded p-3"><h3 class="font-semibold">${section.label}</h3>
        <div class="mt-2 text-sm" aria-live="polite">Loading…</div>${section.write.includes(role) ? `
        <form class="mt-3 space-y-2"><label class="label">New entry <textarea class="input" name="note" maxlength="5000" required></textarea></label>
        <button class="btn btn-secondary" type="submit">Save entry</button><p class="text-sm" role="status"></p></form>` : ''}</section>`);
      details.append(card);
      const listing = card.querySelector('[aria-live]');
      async function refresh() {
        const snapshot = await records.orderBy('createdAt', 'desc').limit(50).get({
          source: 'server'
        });
        if (!active() || selectionVersion !== version) return;
        listing.innerHTML = snapshot.empty ? 'No entries yet.' : snapshot.docs.map(doc => {
          const item = doc.data();
          return `<article class="border-b py-2"><p class="text-xs text-gray-500">${esc(fmtDate(item.createdAt))}</p><p class="whitespace-pre-wrap">${esc(item.note)}</p></article>`;
        }).join('');
      }
      const form = card.querySelector('form');
      if (form) form.onsubmit = async event => {
        event.preventDefault();
        const button = form.querySelector('button');
        const feedback = form.querySelector('[role="status"]');
        const note = form.elements.note.value.trim();
        if (!active() || selectionVersion !== version || !note || button.disabled) return;
        button.disabled = true;
        try {
          await records.add({
            note,
            createdBy: uid,
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
          });
          form.reset();
          feedback.textContent = 'Entry saved.';
          await refresh().catch(() => {
            feedback.textContent = 'Entry saved. Reopen the patient to refresh the list.';
          });
        } catch (_unused6) {
          feedback.textContent = 'Could not save the entry. Check your permissions and connection.';
        } finally {
          button.disabled = false;
        }
      };
      await refresh().catch(() => {
        listing.textContent = 'Could not load entries.';
      });
    }));
  }
  picker.onchange = loadRecord;
  if (registration) registration.onsubmit = async event => {
    event.preventDefault();
    const button = registration.querySelector('button');
    const {
      firstName,
      lastName,
      dob
    } = Object.fromEntries(new FormData(registration));
    if (!active() || button.disabled || !firstName.trim() || !lastName.trim()) return;
    button.disabled = true;
    try {
      const ref = await patients.add({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        dob,
        createdBy: uid,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      registration.reset();
      status.textContent = 'Patient registered in SUM Children Home Girls.';
      await loadPatients(ref.id).then(loadRecord).catch(() => {
        status.textContent = 'Patient registered. Reopen SUM Children Home Girls to refresh.';
      });
    } catch (_unused7) {
      status.textContent = 'Could not register the patient. Check your permissions and connection.';
    } finally {
      button.disabled = false;
    }
  };
  await loadPatients().catch(() => {
    if (!active()) return;
    if (registration) registration.closest('details').hidden = true;
    picker.disabled = true;
    status.textContent = 'SUM Children Home Girls records are unavailable.';
  });
}

// ---------- CONTRACT PATIENTS ----------
const CONTRACT_SECTIONS = {
  appointments: {
    label: 'Appointments',
    read: ['admin', 'reception', 'doctor', 'nurse'],
    write: ['admin', 'reception']
  },
  consultations: {
    label: 'Consultations',
    read: ['admin', 'doctor', 'nurse'],
    write: ['doctor']
  },
  triage: {
    label: 'Triage and vitals',
    read: ['admin', 'doctor', 'nurse'],
    write: ['nurse', 'doctor']
  },
  laboratory: {
    label: 'Lab orders and results',
    read: ['admin', 'doctor', 'nurse', 'lab'],
    write: ['doctor', 'lab']
  },
  imaging: {
    label: 'Imaging orders and results',
    read: ['admin', 'doctor', 'nurse', 'radiology'],
    write: ['doctor', 'radiology']
  },
  prescriptions: {
    label: 'Prescriptions and dispensing',
    read: ['admin', 'doctor', 'nurse', 'pharmacy'],
    write: ['doctor', 'pharmacy']
  },
  billing: {
    label: 'Billing notes',
    read: ['admin', 'reception', 'cashier'],
    write: ['admin', 'cashier']
  }
};
async function viewContracts(container) {
  var _auth$currentUser9;
  const uid = (_auth$currentUser9 = auth.currentUser) === null || _auth$currentUser9 === void 0 ? void 0 : _auth$currentUser9.uid;
  const role = CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role;
  if (!uid || !NAV_ITEMS.find(item => item.key === 'contracts').roles.includes(role)) return;
  const contracts = db.collection('contracts');
  const mayRegister = ['admin', 'reception', 'doctor'].includes(role);
  const mayManageFunds = ['admin', 'cashier', 'finance'].includes(role);
  const panel = el(`<section class="card p-6 space-y-4">
    <div><h2 class="text-xl font-bold">${role === 'finance' ? 'Contract Finance' : 'Contract Patients'}</h2>
      <p class="text-sm text-gray-600">${role === 'finance' ? 'Company accounts, available funds, charges, and balances.' : 'Contract registrations and clinic records are kept separately from general patients.'}</p></div>
    <p role="status" id="contractsStatus" class="text-sm">Loading contract patients…</p>
    <div id="contractCompanyTabs" class="flex gap-2 overflow-x-auto py-1" role="tablist" aria-label="Contract companies"></div>
    <label class="label">${role === 'finance' ? 'Financial account' : 'Contract patient'} <select class="input" id="contractPatient"><option value="">${role === 'finance' ? 'Choose an account' : 'Choose a patient'}</option></select></label>
    ${mayRegister ? `<details open class="border rounded p-3">
      <summary class="font-semibold cursor-pointer">Register a contract patient</summary>
      <form id="contractRegistration" class="mt-3 space-y-2">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label class="label">First name <input class="input" name="firstName" maxlength="100" required></label>
          <label class="label">Last name <input class="input" name="lastName" maxlength="100" required></label>
          <label class="label">Date of birth <input class="input" name="dob" type="date" max="${todayStr()}"></label>
          <label class="label">Contract / employer <input class="input" name="contractName" maxlength="120" required></label>
          <label class="label">Member / reference number <input class="input" name="memberRef" maxlength="80"></label>
          <label class="label">Contract expiry <input class="input" name="contractExpiry" type="date"></label>
        </div>
        <button type="submit" class="btn btn-primary">Register contract patient</button>
      </form>
    </details>` : '<p class="border rounded p-3 text-sm text-gray-600">Patient registration is available to Admin and Reception staff.</p>'}
    <div id="contractDetails" class="space-y-4"></div>
  </section>`);
  container.replaceChildren(panel);
  const status = panel.querySelector('#contractsStatus');
  const picker = panel.querySelector('#contractPatient');
  const companyTabs = panel.querySelector('#contractCompanyTabs');
  const details = panel.querySelector('#contractDetails');
  const registration = panel.querySelector('#contractRegistration');
  const active = () => {
    var _auth$currentUser0;
    return panel.isConnected && ((_auth$currentUser0 = auth.currentUser) === null || _auth$currentUser0 === void 0 ? void 0 : _auth$currentUser0.uid) === uid;
  };
  let selectionVersion = 0;
  let contractPatients = [];
  let activeCompany = '*';
  function companyNames() {
    return [...new Set(contractPatients.map(patient => String(patient.contractName || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  }
  function renderCompanyTabs() {
    const companies = companyNames();
    if (activeCompany !== '*' && !companies.includes(activeCompany)) activeCompany = '*';
    const tabs = [['*', 'All companies'], ...companies.map(name => [name, name])];
    companyTabs.replaceChildren(...tabs.map(([key, label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(activeCompany === key));
      button.className = `btn ${activeCompany === key ? 'btn-primary' : 'btn-secondary'} whitespace-nowrap`;
      button.textContent = label;
      button.onclick = () => {
        activeCompany = key;
        renderCompanyTabs();
        renderPatientOptions();
        details.replaceChildren();
      };
      return button;
    }));
  }
  function renderPatientOptions(selected = '') {
    const visiblePatients = contractPatients.filter(patient => activeCompany === '*' || patient.contractName === activeCompany);
    picker.replaceChildren(new Option('Choose a patient', ''));
    visiblePatients.forEach(patient => {
      picker.add(new Option(`${patient.lastName || ''}, ${patient.firstName || ''}${patient.memberRef ? ' · ' + patient.memberRef : ''}`, patient.id));
    });
    picker.value = visiblePatients.some(patient => patient.id === selected) ? selected : '';
    status.textContent = visiblePatients.length ? '' : activeCompany === '*' ? 'No contract patients registered.' : `No contract patients registered for ${activeCompany}.`;
  }
  async function loadPatients(selected = '') {
    const snapshot = await contracts.orderBy('lastName').get({
      source: 'server'
    });
    if (!active()) return;
    contractPatients = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
    renderCompanyTabs();
    renderPatientOptions(selected);
  }
  async function loadRecord() {
    const id = picker.value;
    const version = ++selectionVersion;
    details.replaceChildren();
    if (!id) return;
    if (role !== 'finance') appendProgramReportButton(details, 'contracts', id, CONTRACT_SECTIONS, 'Contract Patient');
    const patientDoc = await contracts.doc(id).get({
      source: 'server'
    });
    if (!active() || selectionVersion !== version || !patientDoc.exists) return;
    const patient = patientDoc.data();
    const heading = el(`<section class="card p-4 space-y-3">
      <div><h3 class="text-lg font-semibold">${esc(patient.firstName)} ${esc(patient.lastName)}</h3>
        <p class="text-sm text-gray-600">${esc(patient.contractName || 'Contract')} · Member / reference: ${esc(patient.memberRef || '—')} · Expires: ${esc(patient.contractExpiry || '—')}</p>
        <p class="text-xs text-gray-500">${role === 'finance' ? 'Account holder and contract details are shown to identify this financial ledger.' : 'This registration and its care records are separate from the general Patients list.'}</p></div>
      <div id="contractFunds"></div>
    </section>`);
    details.append(heading);
    if (mayManageFunds) await loadFunds(id, heading.querySelector('#contractFunds'), version);else heading.querySelector('#contractFunds').innerHTML = '<p class="text-sm text-gray-500">Funds and account balance are available to finance staff.</p>';
    const sections = Object.entries(CONTRACT_SECTIONS).filter(([, section]) => section.read.includes(role));
    await Promise.all(sections.map(async ([key, section]) => {
      const records = contracts.doc(id).collection(key);
      const card = el(`<section class="border rounded p-3"><h3 class="font-semibold">${section.label}</h3>
        <div class="mt-2 text-sm" aria-live="polite">Loading…</div>${section.write.includes(role) ? `
        <form class="mt-3 space-y-2"><label class="label">New entry <textarea class="input" name="note" maxlength="5000" required></textarea></label>
        <button class="btn btn-secondary" type="submit">Save entry</button><p class="text-sm" role="status"></p></form>` : ''}</section>`);
      details.append(card);
      const listing = card.querySelector('[aria-live]');
      async function refresh() {
        const snapshot = await records.orderBy('createdAt', 'desc').limit(50).get({
          source: 'server'
        });
        if (!active() || selectionVersion !== version) return;
        listing.innerHTML = snapshot.empty ? 'No entries yet.' : snapshot.docs.map(doc => {
          const item = doc.data();
          return `<article class="border-b py-2"><p class="text-xs text-gray-500">${esc(fmtDate(item.createdAt))}</p><p class="whitespace-pre-wrap">${esc(item.note)}</p></article>`;
        }).join('');
      }
      const form = card.querySelector('form');
      if (form) form.onsubmit = async event => {
        event.preventDefault();
        const button = form.querySelector('button');
        const feedback = form.querySelector('[role="status"]');
        const note = form.elements.note.value.trim();
        if (!active() || selectionVersion !== version || !note || button.disabled) return;
        button.disabled = true;
        try {
          await records.add({
            note,
            createdBy: uid,
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
          });
          form.reset();
          feedback.textContent = 'Entry saved.';
          await refresh().catch(() => {
            feedback.textContent = 'Entry saved. Reopen this patient to refresh.';
          });
        } catch (_unused8) {
          feedback.textContent = 'Could not save the entry. Check permissions and connection.';
        } finally {
          button.disabled = false;
        }
      };
      await refresh().catch(() => {
        listing.textContent = 'Could not load entries.';
      });
    }));
  }
  async function loadFunds(contractId, host, version) {
    const funds = contracts.doc(contractId).collection('funds');
    host.innerHTML = '<p class="text-sm">Loading account…</p>';
    try {
      const snapshot = await funds.orderBy('createdAt', 'desc').get({
        source: 'server'
      });
      if (!active() || selectionVersion !== version) return;
      const entries = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));
      const balance = entries.reduce((sum, item) => sum + (item.kind === 'funding' ? item.amount : -item.amount), 0);
      const balanceLabel = balance > 0 ? 'Funds available' : balance < 0 ? 'Debt owed' : 'Funds balance';
      const shownBalance = Math.abs(balance);
      host.innerHTML = `<section class="rounded-xl border border-teal-200 bg-teal-50 p-4 space-y-3">
        <div class="flex flex-wrap items-end justify-between gap-2">
          <div><h3 class="font-semibold">Finance account</h3><p class="text-sm text-gray-600">${balanceLabel}</p></div>
          <strong class="text-xl ${balance < 0 ? 'text-red-700' : 'text-teal-800'}">KES ${shownBalance.toLocaleString()}</strong>
        </div>
        <p class="text-xs text-gray-600">Charges subtract from available funds automatically. Any amount below zero appears as debt owed.</p>
        ${entries.length ? `<div class="overflow-x-auto"><table><thead><tr><th>Date</th><th>Entry</th><th>Amount (KES)</th><th>By</th></tr></thead><tbody>
          ${entries.map(item => `<tr><td>${esc(fmtDate(item.createdAt))}</td><td>${item.kind === 'charge' ? 'Charge' : 'Funds added'} · ${esc(item.note)}</td><td class="${item.kind === 'charge' ? 'text-red-700' : 'text-teal-800'}">${item.kind === 'charge' ? '−' : '+'}${item.amount.toLocaleString()}</td><td>${esc(item.createdByName || '')}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="text-sm text-gray-500">No account entries yet.</p>'}
        <form id="contractFundsForm" class="grid grid-cols-1 md:grid-cols-4 gap-2 border-t border-teal-200 pt-3">
          <label class="label">Entry type <select class="input" name="kind"><option value="funding">Add funds</option><option value="charge">Charge account</option></select></label>
          <label class="label">Amount (KES) <input class="input" type="number" name="amount" min="1" step="1" required></label>
          <label class="label md:col-span-2">Reason / reference <input class="input" name="note" maxlength="250" required></label>
          <div class="md:col-span-4 flex items-center justify-between gap-2"><p role="status" class="text-sm"></p><button class="btn btn-primary" type="submit">Post account entry</button></div>
        </form>
      </section>`;
      const form = host.querySelector('#contractFundsForm');
      form.onsubmit = async event => {
        event.preventDefault();
        const button = form.querySelector('button');
        const feedback = form.querySelector('[role="status"]');
        const amount = Number(form.elements.amount.value);
        const kind = form.elements.kind.value;
        const note = form.elements.note.value.trim();
        if (!active() || selectionVersion !== version || button.disabled) return;
        if (!Number.isSafeInteger(amount) || amount <= 0 || !note || !['funding', 'charge'].includes(kind)) {
          feedback.textContent = 'Enter a whole KES amount and a reason.';
          return;
        }
        button.disabled = true;
        try {
          await funds.add({
            kind,
            amount,
            note,
            createdBy: uid,
            createdByName: CURRENT_USER.name || CURRENT_USER.email || '',
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
          });
          form.reset();
          feedback.textContent = kind === 'charge' ? 'Charge posted and funds balance reduced.' : 'Funds added.';
          await loadFunds(contractId, host, version);
        } catch (_unused9) {
          feedback.textContent = 'Could not post the account entry. Check permissions and connection.';
        } finally {
          if (button.isConnected) button.disabled = false;
        }
      };
    } catch (_unused0) {
      if (active() && selectionVersion === version) host.textContent = 'Finance account is unavailable.';
    }
  }
  picker.onchange = loadRecord;
  if (registration) registration.onsubmit = async event => {
    event.preventDefault();
    const button = registration.querySelector('button');
    const values = Object.fromEntries(new FormData(registration));
    if (!active() || button.disabled || !values.firstName.trim() || !values.lastName.trim() || !values.contractName.trim()) return;
    button.disabled = true;
    try {
      const ref = await contracts.add({
        firstName: values.firstName.trim(),
        lastName: values.lastName.trim(),
        dob: values.dob,
        contractName: values.contractName.trim(),
        memberRef: values.memberRef.trim(),
        contractExpiry: values.contractExpiry,
        createdBy: uid,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      registration.reset();
      activeCompany = values.contractName.trim();
      status.textContent = 'Contract patient registered.';
      await loadPatients(ref.id).then(loadRecord).catch(() => {
        status.textContent = 'Registered. Reopen Contract Patients to refresh.';
      });
    } catch (_unused1) {
      status.textContent = 'Could not register the contract patient. Check permissions and connection.';
    } finally {
      button.disabled = false;
    }
  };
  await loadPatients().catch(() => {
    if (!active()) return;
    if (registration) registration.closest('details').hidden = true;
    picker.disabled = true;
    status.textContent = 'Contract patient records are unavailable.';
  });
}

// ---------- MISSION ----------
const MISSION_SECTIONS = {
  appointments: {
    label: 'Appointments',
    read: ['admin', 'reception', 'doctor', 'nurse'],
    write: ['admin', 'reception']
  },
  consultations: {
    label: 'Consultations',
    read: ['admin', 'doctor', 'nurse'],
    write: ['doctor']
  },
  triage: {
    label: 'Triage and vitals',
    read: ['admin', 'doctor', 'nurse'],
    write: ['nurse', 'doctor']
  },
  laboratory: {
    label: 'Lab orders and results',
    read: ['admin', 'doctor', 'nurse', 'lab'],
    write: ['doctor', 'lab']
  },
  imaging: {
    label: 'Imaging orders and results',
    read: ['admin', 'doctor', 'nurse', 'radiology'],
    write: ['doctor', 'radiology']
  },
  prescriptions: {
    label: 'Prescriptions and dispensing',
    read: ['admin', 'doctor', 'nurse', 'pharmacy'],
    write: ['doctor', 'pharmacy']
  },
  billing: {
    label: 'Billing',
    read: ['admin', 'reception', 'cashier'],
    write: ['admin', 'reception', 'cashier']
  }
};
const SCHOOL_CLINIC_SYNC_URL = 'https://clinic-school-sync.johnkimaninyoro.workers.dev/sync';
const SCHOOL_SYNCABLE_SECTIONS = new Set(['consultations', 'triage', 'laboratory', 'imaging', 'prescriptions']);
async function viewMission(container) {
  var _auth$currentUser1;
  const uid = (_auth$currentUser1 = auth.currentUser) === null || _auth$currentUser1 === void 0 ? void 0 : _auth$currentUser1.uid;
  const role = CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role;
  if (!uid || !NAV_ITEMS.find(item => item.key === 'mission').roles.includes(role)) return;
  const patients = db.collection('missionPatients');
  const mcaPatients = db.collection('mcaMissionPatients');
  const mayRegister = ['admin', 'reception', 'doctor'].includes(role);
  const panel = el(`<section class="card p-6 space-y-4">
    <h2 class="text-xl font-bold">Mission Employees & Students</h2>
    <p class="text-sm text-gray-600">Mission employee and student registrations with dedicated medical records.</p>
    <p class="text-xs text-gray-500">New student clinical notes are copied to the school Clinic Visits record by admission number. Employee, appointment, and billing notes stay in Clinic HMS.</p>
    <p role="status" id="missionStatus" class="text-sm">Loading Mission persons…</p>
    <div class="border rounded p-3 space-y-2" id="missionSearchBox">
      <label class="label">Find an employee or school student by name or admission number
        <input class="input" id="missionSearch" maxlength="50" autocomplete="off" placeholder="Name or admission number">
      </label>
      <button type="button" id="missionSearchButton" class="btn btn-secondary">Search people</button>
      <p id="missionSearchStatus" class="text-sm text-gray-600" role="status">Search registered people and both school student directories.</p>
      <div id="missionSearchResults" class="space-y-2" role="list"></div>
    </div>
    <div id="missionTypeTabs" class="flex gap-2 overflow-x-auto py-1" role="tablist" aria-label="People type">
      <button type="button" class="btn btn-primary" role="tab" aria-selected="true" data-type="*">All</button>
      <button type="button" class="btn btn-secondary" role="tab" aria-selected="false" data-type="employee">Employees</button>
      <button type="button" class="btn btn-secondary" role="tab" aria-selected="false" data-type="student">Students</button>
    </div>
    <label class="label">Mission employee or student <select class="input" id="missionPatient"><option value="">Choose a person</option></select></label>
    ${mayRegister ? `<details open class="border rounded p-3">
      <summary class="font-semibold cursor-pointer">Register a mission employee or student</summary>
      <form id="missionRegistration" class="mt-3 space-y-2">
        <label class="label">First name <input class="input" name="firstName" maxlength="100" required></label>
        <label class="label">Last name <input class="input" name="lastName" maxlength="100" required></label>
        <label class="label">Date of birth <input class="input" name="dob" type="date" max="${todayStr()}"></label>
        <label class="label">Person type
          <select class="input" name="personType" required><option value="employee">Employee</option><option value="student">Student</option></select>
        </label>
        <label class="label" id="missionEmployerLabel">Employer <select class="input" name="employer"><option value="">Choose employer</option><option value="mchs">Mara Christian High School</option><option value="mca">Mara Christian Academy</option><option value="sum">SUM</option><option value="ten31">Ten31</option><option value="other">Other</option></select></label>
        <label class="label">School for students <select class="input" name="schoolId"><option value="">Choose school</option><option value="mchs">Mara Christian High School</option><option value="mca">Mara Christian Academy</option></select></label>
        <button type="button" id="missionFindMca" class="btn btn-secondary">Find MCA student</button>
        <label class="label">Department / class <input class="input" name="departmentOrClass" maxlength="120"></label>
        <label class="label">Student admission number / employee number <input class="input" name="missionRef" maxlength="100"></label>
        <p id="missionRegistrationHint" class="text-sm text-gray-600" role="status" hidden></p>
        <button type="submit" class="btn btn-primary">Register person</button>
        <button type="button" id="missionRegisterNew" class="btn btn-secondary" style="display:none">Register a new person</button>
      </form>
    </details>` : '<p class="border rounded p-3 text-sm text-gray-600">Patient registration is available to Admin, Reception and Doctor staff.</p>'}
    <div id="missionDetails" class="space-y-4"></div>
  </section>`);
  container.replaceChildren(panel);
  const status = panel.querySelector('#missionStatus');
  if (role === 'admin') status.insertAdjacentElement('afterend', el('<button type="button" id="missionMcaStatus" class="btn btn-secondary">Check MCA connection</button>'));
  const picker = panel.querySelector('#missionPatient');
  const typeTabs = panel.querySelector('#missionTypeTabs');
  const details = panel.querySelector('#missionDetails');
  const registration = panel.querySelector('#missionRegistration');
  const searchInput = panel.querySelector('#missionSearch');
  const searchButton = panel.querySelector('#missionSearchButton');
  const searchStatus = panel.querySelector('#missionSearchStatus');
  const searchResults = panel.querySelector('#missionSearchResults');
  const active = () => {
    var _auth$currentUser10;
    return panel.isConnected && ((_auth$currentUser10 = auth.currentUser) === null || _auth$currentUser10 === void 0 ? void 0 : _auth$currentUser10.uid) === uid;
  };
  let selectionVersion = 0;
  let missionPeople = [];
  let searchVersion = 0;
  let mcaAvailable = false;
  let activeType = '*';
  const schoolSyncStates = new Map();
  function fillRegistrationFromSelection() {
    if (!registration) return;
    const person = missionPeople.find(item => item.id === picker.value);
    registration.reset();
    ['firstName', 'lastName', 'dob', 'personType', 'departmentOrClass', 'missionRef', 'schoolId', 'employer'].forEach(name => {
      const field = registration.elements[name];
      if (person) field.value = person[name] || '';
      field.disabled = Boolean(person);
    });
    if (!person && activeType !== '*') registration.elements.personType.value = activeType;
    registration.querySelector('#missionEmployerLabel').hidden = registration.elements.personType.value !== 'employee';
    registration.querySelector('[type="submit"]').style.display = person ? 'none' : '';
    registration.querySelector('#missionRegisterNew').style.display = person ? '' : 'none';
    const hint = registration.querySelector('#missionRegistrationHint');
    hint.hidden = !person;
    hint.textContent = person ? 'Details for the selected person. Record care in the sections below.' : '';
    registration.querySelector("#missionFindMca").hidden = Boolean(person) || registration.elements.personType.value !== "student" || registration.elements.schoolId.value !== "mca";
  }
  function renderTypeTabs() {
    typeTabs.querySelectorAll('[data-type]').forEach(button => {
      const selected = button.dataset.type === activeType;
      button.classList.toggle('btn-primary', selected);
      button.classList.toggle('btn-secondary', !selected);
      button.setAttribute('aria-selected', String(selected));
    });
  }
  function renderPatientOptions(selected = '') {
    const visiblePeople = missionPeople.filter(person => activeType === '*' || person.personType === activeType);
    picker.replaceChildren(new Option('Choose a person', ''));
    visiblePeople.forEach(person => {
      const typeLabel = person.personType === 'student' ? person.clinicCollection === 'mcaMissionPatients' ? 'Student - MCA' : 'Student - existing' : 'Employee' + (person.employer ? ' - ' + ({
        mchs: 'Mara High',
        mca: 'MCA',
        sum: 'SUM',
        ten31: 'Ten31',
        other: 'Other'
      }[person.employer] || person.employer) : '');
      const reference = person.missionRef ? ` · ${person.missionRef}` : '';
      picker.add(new Option(`${person.lastName || ''}, ${person.firstName || ''} · ${typeLabel}${reference}`, person.id));
    });
    picker.value = visiblePeople.some(person => person.id === selected) ? selected : '';
    status.textContent = visiblePeople.length ? '' : activeType === 'student' ? 'No mission students registered.' : activeType === 'employee' ? 'No mission employees registered.' : 'No mission employees or students registered.';
  }
  async function loadPatients(selected = '') {
    const snapshot = await patients.orderBy('lastName').get({
      source: 'server'
    });
    let mcaSnapshot;
    try {
      mcaSnapshot = await mcaPatients.orderBy('lastName').get({
        source: 'server'
      });
      mcaAvailable = true;
    } catch (_unused10) {
      mcaSnapshot = {
        docs: []
      };
      mcaAvailable = false;
    }
    if (!active()) return;
    if (registration) registration.elements.schoolId.querySelector('option[value="mca"]').disabled = !mcaAvailable;
    missionPeople = snapshot.docs.map(doc => ({
      ...doc.data(),
      id: doc.id,
      docId: doc.id,
      clinicCollection: 'missionPatients'
    })).concat(mcaSnapshot.docs.map(doc => ({
      ...doc.data(),
      id: 'mca:' + doc.id,
      docId: doc.id,
      clinicCollection: 'mcaMissionPatients'
    })));
    renderTypeTabs();
    renderPatientOptions(selected);
    fillRegistrationFromSelection();
  }
  function schoolName(id) {
    return id === 'mca' ? 'MCA' : 'Mara High';
  }
  function displaySearchResult(label, action) {
    const row = document.createElement('div');
    row.setAttribute('role', 'listitem');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary w-full text-left';
    button.textContent = label;
    button.onclick = action;
    row.appendChild(button);
    searchResults.appendChild(row);
  }
  async function selectSchoolSearchResult(result, version) {
    if (!mayRegister || !active() || searchVersion !== version || !registration) return;
    searchStatus.textContent = 'Checking the school student identity.';
    try {
      const student = await findSchoolStudent(result.missionRef, result.schoolId);
      if (!active() || searchVersion !== version) return;
      if (student.schoolId !== result.schoolId || student.studentId !== result.studentId || admissionKey(student.missionRef) !== admissionKey(result.missionRef)) throw new Error('The school result changed. Search again.');
      const matches = missionPeople.filter(person => person.personType === 'student' && admissionKey(person.missionRef) === admissionKey(student.missionRef));
      if (matches.length) {
        const same = matches.length === 1 && (result.schoolId === 'mca' ? matches[0].clinicCollection === 'mcaMissionPatients' && matches[0].schoolId === 'mca' && matches[0].schoolStudentId === student.studentId : matches[0].clinicCollection === 'missionPatients' && matches[0].schoolId === 'mchs' && String(matches[0].firstName || '').trim().toUpperCase() === student.firstName.trim().toUpperCase() && String(matches[0].lastName || '').trim().toUpperCase() === student.lastName.trim().toUpperCase());
        if (!same) throw new Error('An existing clinic student uses this number. Ask an administrator to review the school before registering.');
        activeType = 'student';
        renderTypeTabs();
        renderPatientOptions(matches[0].id);
        await loadRecord();
        searchStatus.textContent = 'Already registered in SUM. Open the visit below.';
        return;
      }
      picker.value = '';
      await loadRecord();
      if (!active() || searchVersion !== version) return;
      registration.reset();
      registration.elements.personType.value = 'student';
      registration.elements.schoolId.value = student.schoolId;
      ['firstName', 'lastName', 'dob', 'departmentOrClass', 'missionRef'].forEach(name => {
        registration.elements[name].value = student[name] || '';
      });
      registration.querySelector('#missionEmployerLabel').hidden = true;
      registration.querySelector('#missionFindMca').hidden = student.schoolId !== 'mca';
      registration.closest('details').open = true;
      searchStatus.textContent = schoolName(student.schoolId) + ' student found. Review the filled details, then select Register person to start a visit.';
    } catch (error) {
      if (active() && searchVersion === version) searchStatus.textContent = error.message || 'School student could not be checked.';
    }
  }
  async function searchPeople() {
    const query = searchInput.value.normalize('NFKC').trim();
    const version = ++searchVersion;
    searchResults.replaceChildren();
    if (query.length < 2) {
      searchStatus.textContent = 'Enter at least two name or admission characters.';
      return;
    }
    searchButton.disabled = true;
    searchStatus.textContent = 'Searching registered people and school students.';
    const words = query.toUpperCase().split(/\s+/);
    const local = missionPeople.filter(person => {
      const label = [person.firstName, person.lastName, person.missionRef, person.departmentOrClass].join(' ').toUpperCase();
      return words.every(word => label.includes(word));
    }).slice(0, 12);
    let schoolStudents = [],
      unavailable = [],
      schoolError = '';
    try {
      if (mayRegister) {
        const user = auth.currentUser;
        if (!user || user.uid !== uid) throw new Error('Sign in again.');
        const response = await fetch(SCHOOL_CLINIC_SYNC_URL.replace(/\/sync$/, '/school-student-search'), {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + (await user.getIdToken()),
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            query
          })
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok || !body.ok) throw new Error(body.error || 'School search is unavailable.');
        schoolStudents = Array.isArray(body.students) ? body.students.slice(0, 24) : [];
        unavailable = Array.isArray(body.unavailableSchools) ? body.unavailableSchools : [];
      }
    } catch (error) {
      schoolError = error.message || 'School search is temporarily unavailable.';
    }
    try {
      if (!active() || searchVersion !== version) return;
      local.forEach(person => displaySearchResult([person.lastName || '', person.firstName || ''].join(', ') + ' · Registered in SUM · ' + (person.personType === 'student' ? person.schoolId ? schoolName(person.schoolId) : 'School needs review' : {
        mchs: 'Mara High',
        mca: 'MCA',
        sum: 'SUM',
        ten31: 'Ten31',
        other: 'Other'
      }[person.employer] || 'Employee') + (person.missionRef ? ' · ' + person.missionRef : ''), async () => {
        if (!active() || searchVersion !== version) return;
        activeType = '*';
        renderTypeTabs();
        renderPatientOptions(person.id);
        await loadRecord();
        searchStatus.textContent = 'Registered person opened.';
      }));
      schoolStudents.forEach(student => displaySearchResult([student.lastName || '', student.firstName || ''].join(', ') + ' · ' + schoolName(student.schoolId) + (student.departmentOrClass ? ' · ' + student.departmentOrClass : '') + ' · Admission ' + student.missionRef, () => selectSchoolSearchResult(student, version)));
      searchStatus.textContent = local.length || schoolStudents.length ? local.length + schoolStudents.length + ' matches. Choose the correct school and person.' : 'No matches. You can still use the existing school-specific admission lookup below.';
      if (unavailable.length) searchStatus.textContent += ' ' + unavailable.map(schoolName).join(' and ') + ' search is temporarily unavailable.';
      if (schoolError) searchStatus.textContent += ' ' + schoolError;
    } catch (error) {
      if (active() && searchVersion === version) searchStatus.textContent = error.message || 'Search is temporarily unavailable.';
    } finally {
      searchButton.disabled = false;
    }
  }
  searchInput.oninput = () => {
    ++searchVersion;
    searchResults.replaceChildren();
  };
  searchInput.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      searchPeople();
    }
  };
  searchButton.onclick = searchPeople;
  function canSendToSchool(person, sectionKey) {
    var _person$missionRef;
    return (person === null || person === void 0 ? void 0 : person.personType) === 'student' && Boolean((_person$missionRef = person.missionRef) === null || _person$missionRef === void 0 ? void 0 : _person$missionRef.trim()) && SCHOOL_SYNCABLE_SECTIONS.has(sectionKey);
  }
  async function syncStudentNote(person, sectionKey, recordId) {
    const user = auth.currentUser;
    if (!user || !canSendToSchool(person, sectionKey)) throw new Error('A student admission number is required.');
    const token = await user.getIdToken();
    const response = await fetch(person.clinicCollection === "mcaMissionPatients" ? SCHOOL_CLINIC_SYNC_URL.replace(/\/sync$/, "/mca-sync") : SCHOOL_CLINIC_SYNC_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        missionPatientId: person.docId || person.id,
        ...(person.clinicCollection === "mcaMissionPatients" ? {
          schoolId: "mca"
        } : {}),
        missionRef: person.missionRef.trim(),
        sourceRecordId: recordId,
        section: sectionKey
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) throw new Error(result.error || 'School copy could not be sent.');
    schoolSyncStates.set(recordId, 'synced');
  }
  async function retryStudentNote(person, sectionKey, recordId, button, feedback) {
    button.disabled = true;
    feedback.textContent = 'Sending to school records…';
    try {
      await syncStudentNote(person, sectionKey, recordId);
      feedback.textContent = 'Copied to the school Clinic Visits record.';
      await loadRecord();
    } catch (_unused11) {
      schoolSyncStates.set(recordId, 'failed');
      feedback.textContent = 'Saved in Clinic HMS. School copy failed; check the admission number and retry.';
      button.disabled = false;
    }
  }
  typeTabs.onclick = event => {
    const button = event.target.closest('[data-type]');
    if (!button) return;
    activeType = button.dataset.type;
    renderTypeTabs();
    renderPatientOptions();
    fillRegistrationFromSelection();
    details.replaceChildren();
  };
  async function loadRecord() {
    fillRegistrationFromSelection();
    const id = picker.value;
    const version = ++selectionVersion;
    details.replaceChildren();
    if (!id) return;
    const person = missionPeople.find(item => item.id === id);
    if (!person) return;
    appendProgramReportButton(details, person.clinicCollection, person.docId, MISSION_SECTIONS, 'Mission Employee or Student');
    const sections = Object.entries(MISSION_SECTIONS).filter(([, section]) => section.read.includes(role));
    await Promise.all(sections.map(async ([key, section]) => {
      const records = db.collection(person.clinicCollection).doc(person.docId).collection(key);
      const card = el(`<section class="border rounded p-3"><h3 class="font-semibold">${section.label}</h3>
        <div class="mt-2 text-sm" aria-live="polite">Loading…</div>${section.write.includes(role) ? `
        <form class="mt-3 space-y-2"><label class="label">New entry <textarea class="input" name="note" maxlength="5000" required></textarea></label>
        <button class="btn btn-secondary" type="submit">Save entry</button><p class="text-sm" role="status"></p></form>` : ''}</section>`);
      details.append(card);
      const listing = card.querySelector('[aria-live]');
      async function refresh() {
        const snapshot = await records.orderBy('createdAt', 'desc').limit(50).get({
          source: 'server'
        });
        if (!active() || selectionVersion !== version) return;
        listing.innerHTML = snapshot.empty ? 'No entries yet.' : snapshot.docs.map(doc => {
          const item = doc.data();
          const syncState = schoolSyncStates.get(doc.id);
          const retryable = canSendToSchool(person, key) && section.write.includes(role) && item.createdBy === uid && syncState === 'failed';
          const syncLabel = syncState === 'synced' ? 'Copied to school records' : retryable ? 'School copy failed' : '';
          return `<article class="border-b py-2">
            <p class="text-xs text-gray-500">${esc(fmtDate(item.createdAt))}</p>
            <p class="whitespace-pre-wrap">${esc(item.note)}</p>
            ${syncLabel ? `<div class="mt-1 flex items-center gap-2 text-xs text-gray-500"><span>${syncLabel}</span>${retryable ? `<button type="button" class="btn btn-secondary text-xs" data-school-sync="${doc.id}">Retry school copy</button>` : ''}</div>` : ''}
          </article>`;
        }).join('');
        listing.querySelectorAll('[data-school-sync]').forEach(button => {
          button.addEventListener('click', async () => {
            const entry = snapshot.docs.find(doc => doc.id === button.dataset.schoolSync);
            if (!entry) return;
            const feedback = card.querySelector('form [role="status"]');
            if (feedback) await retryStudentNote(person, key, entry.id, button, feedback);
          });
        });
      }
      const form = card.querySelector('form');
      if (form) form.onsubmit = async event => {
        event.preventDefault();
        const button = form.querySelector('button');
        const feedback = form.querySelector('[role="status"]');
        const note = form.elements.note.value.trim();
        if (!active() || selectionVersion !== version || !note || button.disabled) return;
        button.disabled = true;
        try {
          var _person$missionRef2;
          const syncToSchool = canSendToSchool(person, key);
          const entryRef = records.doc();
          await entryRef.set({
            ...(person.clinicCollection === "mcaMissionPatients" ? {
              schoolId: "mca"
            } : {}),
            note,
            createdBy: uid,
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
          });
          form.reset();
          if (syncToSchool) {
            try {
              await syncStudentNote(person, key, entryRef.id);
              feedback.textContent = 'Entry saved and copied to the school Clinic Visits record.';
            } catch (_unused12) {
              schoolSyncStates.set(entryRef.id, 'failed');
              feedback.textContent = 'Entry saved in Clinic HMS. School copy failed; check the admission number and retry.';
            }
          } else if ((person === null || person === void 0 ? void 0 : person.personType) === 'student' && SCHOOL_SYNCABLE_SECTIONS.has(key) && !((_person$missionRef2 = person.missionRef) !== null && _person$missionRef2 !== void 0 && _person$missionRef2.trim())) {
            feedback.textContent = 'Entry saved in Clinic HMS. Add the student admission number to copy it to the school record.';
          } else {
            feedback.textContent = 'Entry saved.';
          }
          await refresh().catch(() => {
            feedback.textContent = 'Entry saved. Reopen the patient to refresh the list.';
          });
        } catch (_unused13) {
          feedback.textContent = 'Could not save the entry. Check your permissions and connection.';
        } finally {
          button.disabled = false;
        }
      };
      await refresh().catch(() => {
        listing.textContent = 'Could not load entries.';
      });
    }));
  }
  function admissionKey(value) {
    return String(value || '').normalize('NFKC').trim().toUpperCase().replace(/\s+/g, '');
  }
  async function registerStudent(data) {
    const key = admissionKey(data.missionRef);
    // Older registrations have random document IDs. Check them before reserving a new ID.
    const [snapshot, mcaSnapshot] = await Promise.all([patients.where('personType', '==', 'student').get({
      source: 'server'
    }), mcaPatients.where('personType', '==', 'student').get({
      source: 'server'
    })]);
    if (mcaSnapshot.docs.some(doc => admissionKey(doc.data().missionRef) === key)) {
      status.textContent = 'An MCA student uses this admission number. Ask an administrator to confirm the school before registering.';
      return null;
    }
    const matches = snapshot.docs.filter(doc => admissionKey(doc.data().missionRef) === key);
    if (!active()) return null;
    if (matches.length > 1) {
      status.textContent = 'Multiple students have this admission number. Ask an administrator to review them. No record was added.';
      return null;
    }
    let existing = matches[0];
    if (!existing) {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
      const id = 'student_' + Array.from(new Uint8Array(bytes), n => ('0' + n.toString(16)).slice(-2)).join('');
      const ref = patients.doc(id);
      existing = await db.runTransaction(async tx => {
        const found = await tx.get(ref);
        if (!active()) throw new Error('Session changed');
        if (found.exists) return found;
        tx.set(ref, data);
        return null;
      });
      if (!existing) return ref;
    }
    if (!active()) return null;
    const record = existing.data();
    if (record.personType !== 'student' || admissionKey(record.missionRef) !== key) {
      status.textContent = 'Registration conflict. Ask an administrator to review the record.';
      return null;
    }
    activeType = 'student';
    await loadPatients(existing.id);
    if (!active()) return null;
    await loadRecord();
    status.textContent = 'Already registered. Check the selected student before adding a visit. No record was added.';
    return null;
  }
  const mcaStatusButton = panel.querySelector('#missionMcaStatus');
  if (mcaStatusButton) mcaStatusButton.onclick = async function () {
    const button = this;
    button.disabled = true;
    status.textContent = 'Checking MCA connection.';
    try {
      const user = auth.currentUser;
      if (!user || user.uid !== uid) throw new Error('Sign in again.');
      const response = await fetch(SCHOOL_CLINIC_SYNC_URL.replace(/\/sync$/, '/mca-status'), {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + (await user.getIdToken()),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          schoolId: 'mca'
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || 'MCA connection is not ready.');
      if (active()) status.textContent = 'MCA credentials verified.';
    } catch (error) {
      if (active()) status.textContent = error.message || 'MCA connection could not be checked.';
    } finally {
      button.disabled = false;
    }
  };
  async function findSchoolStudent(ref, schoolId) {
    const user = auth.currentUser;
    if (!user || user.uid !== uid) throw new Error('Sign in again.');
    if (!['mchs', 'mca'].includes(schoolId)) throw new Error('Choose the correct student school.');
    const route = schoolId === 'mca' ? '/mca-student-match' : '/school-student-match';
    const response = await fetch(SCHOOL_CLINIC_SYNC_URL.replace(/\/sync$/, route), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + (await user.getIdToken()),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        schoolId,
        missionRef: ref
      })
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok) throw new Error(body.error || 'School student lookup is unavailable.');
    return body.student;
  }
  async function findMcaStudent(ref) {
    return findSchoolStudent(ref, 'mca');
  }
  if (registration) {
    const toggleMca = () => {
      registration.querySelector('#missionFindMca').hidden = Boolean(picker.value) || registration.elements.personType.value !== 'student' || registration.elements.schoolId.value !== 'mca';
      registration.querySelector('#missionEmployerLabel').hidden = registration.elements.personType.value !== 'employee';
    };
    registration.addEventListener('change', toggleMca);
    toggleMca();
    registration.querySelector('#missionFindMca').onclick = async function () {
      const button = this,
        ref = registration.elements.missionRef.value.trim();
      if (!ref) {
        status.textContent = 'Enter the MCA admission number first.';
        return;
      }
      button.disabled = true;
      try {
        const student = await findMcaStudent(ref);
        if (!active() || picker.value || registration.elements.schoolId.value !== 'mca' || registration.elements.missionRef.value.trim() !== ref) return;
        ['firstName', 'lastName', 'dob', 'departmentOrClass', 'missionRef'].forEach(name => registration.elements[name].value = student[name] || '');
        status.textContent = 'MCA student found. Check the details before registering.';
      } catch (error) {
        if (active()) status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    };
  }
  async function registerMca(data) {
    const schoolStudent = await findMcaStudent(data.missionRef);
    const key = admissionKey(data.missionRef);
    const identity = value => String(value || '').normalize('NFKC').trim().toUpperCase().replace(/\s+/g, ' ');
    if (!schoolStudent || schoolStudent.schoolId !== 'mca' || !/^[A-Za-z0-9_-]{1,150}$/.test(schoolStudent.studentId || '') || admissionKey(schoolStudent.missionRef) !== key || identity(data.firstName) !== identity(schoolStudent.firstName) || identity(data.lastName) !== identity(schoolStudent.lastName) || data.dob && schoolStudent.dob && data.dob !== schoolStudent.dob) throw new Error('The clinic and MCA student details do not match.');
    const [oldSnapshot, mcaSnapshot] = await Promise.all([patients.where('personType', '==', 'student').get({
      source: 'server'
    }), mcaPatients.where('personType', '==', 'student').get({
      source: 'server'
    })]);
    if (oldSnapshot.docs.some(doc => admissionKey(doc.data().missionRef) === key)) {
      status.textContent = 'An existing student uses this admission number. Ask an administrator to check before creating a duplicate.';
      return null;
    }
    const matches = mcaSnapshot.docs.filter(doc => admissionKey(doc.data().missionRef) === key);
    if (matches.length > 1) {
      status.textContent = 'Multiple MCA records use this number. Ask an administrator to review them.';
      return null;
    }
    if (matches.length) {
      const record = matches[0].data();
      if (record.schoolStudentId !== schoolStudent.studentId) {
        status.textContent = 'MCA identity conflict. Ask an administrator to review it.';
        return null;
      }
      activeType = 'student';
      await loadPatients('mca:' + matches[0].id);
      await loadRecord();
      status.textContent = 'Already registered. No duplicate record was added.';
      return null;
    }
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mca/' + key));
    const id = 'student_mca_' + Array.from(new Uint8Array(bytes), n => ('0' + n.toString(16)).slice(-2)).join('');
    const ref = mcaPatients.doc(id);
    const existing = await db.runTransaction(async tx => {
      const found = await tx.get(ref);
      if (!active()) throw new Error('Session changed.');
      if (found.exists) return found;
      tx.set(ref, {
        ...data,
        schoolId: 'mca',
        schoolStudentId: schoolStudent.studentId
      });
      return null;
    });
    if (existing) {
      status.textContent = 'This MCA student is already registered. Reopen the list.';
      return null;
    }
    return ref;
  }
  picker.onchange = loadRecord;
  if (registration) registration.querySelector('#missionRegisterNew').onclick = () => {
    picker.value = '';
    loadRecord();
    registration.elements.firstName.focus();
  };
  if (registration) registration.onsubmit = async event => {
    event.preventDefault();
    const button = registration.querySelector('[type=submit]');
    const [firstName, lastName, dob, personType, departmentOrClass, missionRef, schoolId, employer] = ['firstName', 'lastName', 'dob', 'personType', 'departmentOrClass', 'missionRef', 'schoolId', 'employer'].map(name => registration.elements[name].value);
    if (picker.value || !active() || button.disabled || !firstName.trim() || !lastName.trim() || !['employee', 'student'].includes(personType)) return;
    if (personType === 'student' && !['mchs', 'mca'].includes(schoolId)) {
      status.textContent = 'Choose the student school.';
      return;
    }
    if (personType === 'student' && schoolId === 'mca' && !mcaAvailable) {
      status.textContent = 'MCA records are temporarily unavailable.';
      return;
    }
    if (personType === 'employee' && !['mchs', 'mca', 'sum', 'ten31', 'other'].includes(employer)) {
      status.textContent = 'Choose the employee employer.';
      return;
    }
    if (personType === 'student' && !missionRef.trim()) {
      status.textContent = 'Enter the school admission number so visits can be matched to the school record.';
      return;
    }
    button.disabled = true;
    try {
      const data = {
        ...(personType === "student" && schoolId === "mchs" ? {
          schoolId: "mchs"
        } : {}),
        ...(personType === "employee" ? {
          employer
        } : {}),
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        dob,
        personType,
        departmentOrClass: departmentOrClass.trim(),
        missionRef: missionRef.trim(),
        createdBy: uid,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      };
      const ref = personType === 'student' ? schoolId === 'mca' ? await registerMca(data) : await registerStudent(data) : await patients.add(data);
      if (!ref || !active()) return;
      registration.reset();
      activeType = personType;
      status.textContent = `${personType === 'student' ? 'Student' : 'Employee'} registered.`;
      await loadPatients(personType === 'student' && schoolId === 'mca' ? 'mca:' + ref.id : ref.id).then(loadRecord).catch(() => {
        status.textContent = 'Registered. Reopen Mission Employees & Students to refresh.';
      });
    } catch (error) {
      status.textContent = error.message || 'Could not register the patient. Check your permissions and connection.';
    } finally {
      button.disabled = false;
    }
  };
  await loadPatients().catch(() => {
    if (!active()) return;
    if (registration) registration.closest('details').hidden = true;
    picker.disabled = true;
    status.textContent = 'Mission records are unavailable.';
  });
}

// ---------- APPOINTMENT REMINDERS ----------
const APPOINTMENT_REMINDER_ROLES = new Set(['admin', 'doctor', 'reception', 'lab', 'radiology', 'radio', 'ortho', 'orthopedics']);
function appointmentArea(appt) {
  return appt.department || 'consultation';
}
function appointmentReminderStatus(appt) {
  if (appt.reminderStatus) return appt.reminderStatus;
  if (appt.status === 'completed') return 'seen';
  if (appt.status === 'cancelled') return 'cancelled';
  return 'pending';
}
function appointmentVisibleToRole(appt, role, uid) {
  if (role === 'admin' || role === 'reception') return true;
  const area = appointmentArea(appt);
  if (role === 'doctor') return appt.doctorId ? appt.doctorId === uid : !appt.department || area === 'consultation';
  if (role === 'lab') return !appt.department || area === 'laboratory';
  if (role === 'radiology' || role === 'radio') return !appt.department || area === 'radiology';
  if (role === 'ortho' || role === 'orthopedics') return !appt.department || area === 'orthopedics';
  return false;
}
function appointmentAreaLabel(area) {
  return {
    consultation: 'Consultation',
    laboratory: 'Laboratory',
    radiology: 'Radiology',
    orthopedics: 'Orthopedics'
  }[area] || area;
}
function appointmentReminderLabel(status) {
  return {
    pending: 'Not called',
    called: 'Called',
    seen: 'Seen',
    postponed: 'Postponed',
    cancelled: 'Cancelled'
  }[status] || status;
}
async function renderAppointmentReminders(host) {
  var _auth$currentUser11;
  if (!host) return;
  const uid = (_auth$currentUser11 = auth.currentUser) === null || _auth$currentUser11 === void 0 ? void 0 : _auth$currentUser11.uid;
  const role = CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role;
  if (!uid || !APPOINTMENT_REMINDER_ROLES.has(role)) {
    host.remove();
    return;
  }
  const title = role === 'admin' || role === 'reception' ? 'Upcoming appointment reminders' : 'My upcoming appointment reminders';
  host.innerHTML = '<section class="card p-4 mb-4"><h3 class="font-semibold">' + title + '</h3><p class="mt-2 text-sm text-gray-500" role="status">Loading appointments…</p></section>';
  try {
    var _auth$currentUser12;
    const snap = await db.collection('appointments').where('date', '>=', todayStr()).orderBy('date', 'asc').limit(250).get();
    if (!host.isConnected || ((_auth$currentUser12 = auth.currentUser) === null || _auth$currentUser12 === void 0 ? void 0 : _auth$currentUser12.uid) !== uid || (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) !== role) return;
    const appointments = snap.docs.map(d => ({
      id: d.id,
      ...d.data()
    })).filter(a => appointmentVisibleToRole(a, role, uid)).sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || ''));
    const rows = appointments.map(a => {
      const status = appointmentReminderStatus(a);
      const statusColor = status === 'seen' ? 'bg-green-100 text-green-700' : status === 'cancelled' ? 'bg-gray-200 text-gray-700' : status === 'called' ? 'bg-blue-100 text-blue-700' : status === 'postponed' ? 'bg-yellow-100 text-yellow-700' : 'bg-gray-100 text-gray-700';
      const canUpdate = status !== 'seen' && status !== 'cancelled';
      const actions = canUpdate ? '<div class="flex flex-wrap gap-2">' + '<button type="button" class="btn btn-secondary text-sm" data-reminder-action="called" data-appt-id="' + esc(a.id) + '">Called</button>' + '<button type="button" class="btn btn-secondary text-sm" data-reminder-action="seen" data-appt-id="' + esc(a.id) + '">Seen</button>' + '<button type="button" class="btn btn-secondary text-sm" data-reminder-action="postpone" data-appt-id="' + esc(a.id) + '">Postpone</button>' + '<button type="button" class="btn btn-secondary text-sm" data-reminder-action="cancelled" data-appt-id="' + esc(a.id) + '">Cancel</button></div>' : '<span class="text-sm text-gray-500">—</span>';
      const p = CACHE.patients.find(x => x.id === a.patientId);
      const patient = a.patientName || (p ? patientName(p) : '—');
      return '<tr>' + '<td><b>' + esc(a.date || '—') + '</b><br><span class="text-sm text-gray-500">' + esc(a.time || '') + '</span></td>' + '<td>' + esc(patient) + '</td>' + '<td>' + esc(appointmentAreaLabel(appointmentArea(a))) + '</td>' + (role === 'admin' || role === 'reception' ? '<td>' + esc(a.phone || '—') + '</td>' : '') + '<td><span class="badge ' + statusColor + '">' + esc(appointmentReminderLabel(status)) + '</span>' + (a.reason ? '<div class="text-xs text-gray-500 mt-1">' + esc(a.reason) + '</div>' : '') + '</td>' + '<td>' + actions + '</td></tr>';
    }).join('');
    const columns = '<th>Date &amp; time</th><th>Patient</th><th>Clinic area</th>' + (role === 'admin' || role === 'reception' ? '<th>Phone</th>' : '') + '<th>Reminder status</th><th>Update</th>';
    host.innerHTML = '<section class="card p-4 mb-4">' + '<div class="flex items-center justify-between gap-2 flex-wrap mb-2"><h3 class="font-semibold">' + title + '</h3>' + '<span class="badge bg-blue-100 text-blue-700">' + appointments.length + ' upcoming</span></div>' + (appointments.length ? '<div class="overflow-x-auto"><table><thead><tr>' + columns + '</tr></thead><tbody>' + rows + '</tbody></table></div>' : '<p class="text-sm text-gray-500">No upcoming appointments for this role or clinic area.</p>') + '</section>';
    host.querySelectorAll('[data-reminder-action]').forEach(button => {
      button.addEventListener('click', () => apptReminderSet(button.dataset.apptId, button.dataset.reminderAction));
    });
  } catch (error) {
    var _auth$currentUser13;
    console.error('Appointment reminders could not load:', error);
    if (host.isConnected && ((_auth$currentUser13 = auth.currentUser) === null || _auth$currentUser13 === void 0 ? void 0 : _auth$currentUser13.uid) === uid) {
      host.innerHTML = '<section class="card p-4 mb-4"><h3 class="font-semibold">' + title + '</h3><p class="mt-2 text-sm text-red-600" role="status">Could not load appointment reminders. Check the connection and try again.</p></section>';
    }
  }
}
async function apptReminderSet(id, action) {
  if (action === 'postpone') return apptPostponeModal(id);
  if (!['called', 'seen', 'cancelled'].includes(action)) return;
  const patch = {
    reminderStatus: action,
    [action + 'At']: firebase.firestore.FieldValue.serverTimestamp(),
    [action + 'By']: CURRENT_USER.uid
  };
  if (action === 'seen') {
    patch.status = 'completed';
    patch.completedAt = firebase.firestore.FieldValue.serverTimestamp();
    patch.completedBy = CURRENT_USER.uid;
  } else if (action === 'cancelled') {
    patch.status = 'cancelled';
    patch.cancelledAt = firebase.firestore.FieldValue.serverTimestamp();
    patch.cancelledBy = CURRENT_USER.uid;
  }
  try {
    await db.collection('appointments').doc(id).update(patch);
    toast('Appointment marked ' + appointmentReminderLabel(action).toLowerCase(), 'success');
    renderView(CURRENT_VIEW);
  } catch (error) {
    console.error('Appointment reminder update failed:', error);
    toast('Could not update appointment. Check permissions and connection.', 'error');
  }
}
async function apptPostponeModal(id) {
  try {
    const snap = await db.collection('appointments').doc(id).get();
    if (!snap.exists) return toast('Appointment not found', 'error');
    const appt = snap.data();
    openModal('<h3 class="text-xl font-bold mb-4">Postpone appointment</h3>' + '<div class="grid grid-cols-2 gap-3">' + '<label class="label">New date<input id="appt_postpone_date" type="date" class="input" min="' + todayStr() + '" value="' + esc(appt.date || todayStr()) + '"></label>' + '<label class="label">New time<input id="appt_postpone_time" type="time" class="input" value="' + esc(appt.time || '09:00') + '"></label></div>' + '<div class="flex justify-end gap-2 mt-4"><button type="button" onclick="closeModal()" class="btn btn-secondary">Keep appointment</button>' + '<button type="button" id="apptPostponeSaveButton" class="btn btn-primary">Save new date</button></div>');
    document.getElementById('apptPostponeSaveButton').onclick = () => apptPostponeSave(id);
  } catch (error) {
    console.error('Appointment could not be opened for postponement:', error);
    toast('Could not open appointment. Check the connection.', 'error');
  }
}
async function apptPostponeSave(id) {
  var _document$getElementB, _document$getElementB2;
  const date = (_document$getElementB = document.getElementById('appt_postpone_date')) === null || _document$getElementB === void 0 ? void 0 : _document$getElementB.value;
  const time = (_document$getElementB2 = document.getElementById('appt_postpone_time')) === null || _document$getElementB2 === void 0 ? void 0 : _document$getElementB2.value;
  if (!date || !time || date < todayStr()) return toast('Choose a valid future date and time', 'error');
  try {
    await db.collection('appointments').doc(id).update({
      date,
      time,
      status: 'scheduled',
      reminderStatus: 'postponed',
      postponedAt: firebase.firestore.FieldValue.serverTimestamp(),
      postponedBy: CURRENT_USER.uid
    });
    closeModal();
    toast('Appointment postponed', 'success');
    renderView(CURRENT_VIEW);
  } catch (error) {
    console.error('Appointment postponement failed:', error);
    toast('Could not postpone appointment. Check permissions and connection.', 'error');
  }
}

// ---------- DASHBOARD ----------
async function viewDashboard(c) {
  var _auth$currentUser14;
  const today = todayStr();
  const uid = (_auth$currentUser14 = auth.currentUser) === null || _auth$currentUser14 === void 0 ? void 0 : _auth$currentUser14.uid;
  const cards = [{
    label: 'Patients Today',
    read: db.collection('visits').where('date', '==', today).get().then(result => result.size)
  }, {
    label: 'Appointments Today',
    read: db.collection('appointments').where('date', '==', today).get().then(result => result.size)
  }, {
    label: 'Total Patients (cached)',
    read: startupPatients.then(() => CACHE.patients.length)
  }, {
    label: 'Revenue Today (KES)',
    read: db.collection('payments').where('date', '==', today).get().then(result => result.docs.reduce((sum, doc) => sum + (doc.data().amount || 0), 0).toLocaleString())
  }];
  c.innerHTML = `
    <header class="dashboard-heading"><h2>Dashboard</h2><p>Clinic activity and quick actions</p></header>
    <div class="dashboard-metrics">
      ${cards.map(x => `<div class="card dashboard-metric"><div class="dashboard-metric-label">${x.label}</div><strong class="dashboard-metric-value">…</strong></div>`).join('')}
    </div>
    <div id="dashboardAppointmentReminders"></div>
    <div class="card dashboard-actions">
      <h3 class="font-semibold mb-2">Quick Actions</h3>
      <div class="flex flex-wrap gap-2">
        <button onclick="newPatientModal()" class="btn btn-primary" data-dashboard-register disabled>+ Register Patient</button>
        <button onclick="renderView('nurse')" class="btn btn-secondary">Nurse Triage</button>
        <button onclick="renderView('consultation')" class="btn btn-secondary">Start Consultation</button>
        <button onclick="renderView('payments')" class="btn btn-secondary">Record Payment</button>
      </div>
    </div>`;
  renderAppointmentReminders(c.querySelector('#dashboardAppointmentReminders'));
  const slots = c.querySelectorAll('.dashboard-metric-value');
  const register = c.querySelector('[data-dashboard-register]');
  startupCache.then(() => {
    var _auth$currentUser15;
    if (register.isConnected && ((_auth$currentUser15 = auth.currentUser) === null || _auth$currentUser15 === void 0 ? void 0 : _auth$currentUser15.uid) === uid) register.disabled = false;
  });
  await Promise.all(cards.map(async ({
    read
  }, index) => {
    var _auth$currentUser16;
    let value;
    try {
      value = await read;
    } catch (error) {
      console.error('Dashboard metric could not load:', error);
      value = 'Unavailable';
    }
    if (slots[index].isConnected && ((_auth$currentUser16 = auth.currentUser) === null || _auth$currentUser16 === void 0 ? void 0 : _auth$currentUser16.uid) === uid) slots[index].textContent = value;
  }));
}

// ============================================================
// PATIENTS MODULE
// ============================================================
async function viewPatients(c) {
  await refreshPatients();
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4 flex-wrap gap-3">
      <div><h2 class="text-2xl font-bold">Patients</h2><p class="text-sm text-gray-500">Patient records grouped by registration date.</p></div>
      <div class="flex gap-2 flex-wrap">
        <input id="patientSearch" placeholder="Search name / phone / number…" class="input" style="width:280px" oninput="filterPatients()">
        <button onclick="newPatientModal()" class="btn btn-primary">+ New Patient</button>
      </div>
    </div>
    <div id="patientGroupingSummary" class="text-sm text-gray-500 mb-3"></div>
    <div id="patientGroups" class="space-y-3"></div>`;
  renderPatientRows(CACHE.patients);
  loadPatientDiagnoses(CACHE.patients, document.getElementById("patientGroups"));
}
async function loadPatientDiagnoses(list, container) {
  const uid = CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.uid;
  const active = () => (container === null || container === void 0 ? void 0 : container.isConnected) && document.getElementById('patientGroups') === container && (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.uid) === uid;
  const batches = [];
  for (let i = 0; i < list.length; i += 10) batches.push(list.slice(i, i + 10));
  async function worker() {
    while (batches.length && active()) {
      const people = batches.shift(),
        latest = new Map();
      try {
        const snap = await db.collection('consultations').where('patientId', 'in', people.map(p => p.id)).get({
          source: 'server'
        });
        if (!active()) return;
        for (const doc of snap.docs) {
          const data = doc.data(),
            stamp = data.createdAt;
          const time = stamp !== null && stamp !== void 0 && stamp.toMillis ? stamp.toMillis() : stamp !== null && stamp !== void 0 && stamp.seconds ? stamp.seconds * 1000 : new Date(stamp || data.date || 0).getTime();
          const previous = latest.get(data.patientId);
          if (!previous || (Number.isFinite(time) ? time : 0) > previous.time) latest.set(data.patientId, {
            time: Number.isFinite(time) ? time : 0,
            diagnosis: String(data.diagnosis || '').trim()
          });
        }
        people.forEach(p => {
          var _latest$get;
          p.consultationDiagnosis = ((_latest$get = latest.get(p.id)) === null || _latest$get === void 0 ? void 0 : _latest$get.diagnosis) || '';
          p.diagnosisLoadFailed = false;
        });
      } catch (_unused14) {
        if (!active()) return;
        people.forEach(p => {
          p.consultationDiagnosis = '';
          p.diagnosisLoadFailed = true;
        });
      }
      if (!active()) return;
      container.querySelectorAll('[data-patient-diagnosis]').forEach(cell => {
        const person = people.find(p => p.id === cell.getAttribute('data-patient-diagnosis'));
        if (person) {
          cell.textContent = person.consultationDiagnosis || person.diagnosis || '-';
          cell.title = person.diagnosisLoadFailed ? 'Consultation diagnosis could not be loaded. Showing registration diagnosis when available.' : person.consultationDiagnosis ? 'Latest consultation diagnosis' : 'Registration diagnosis';
        }
      });
    }
  }
  await Promise.all([worker(), worker(), worker()]);
}
function filterPatients() {
  const q = document.getElementById('patientSearch').value.toLowerCase();
  const filtered = CACHE.patients.filter(p => patientName(p).toLowerCase().includes(q) || (p.phone || '').includes(q) || (p.number || '').toLowerCase().includes(q));
  renderPatientRows(filtered);
}
function renderPatientRows(list) {
  const container = document.getElementById('patientGroups');
  const summary = document.getElementById('patientGroupingSummary');
  if (!container) return;
  if (!list.length) {
    if (summary) summary.textContent = '';
    container.innerHTML = `<div class="card p-6 text-center text-gray-500">${CACHE.patients.length ? 'No matching patients.' : 'No patients yet. Click “+ New Patient” to register one.'}</div>`;
    return;
  }
  const groups = new Map();
  list.forEach(patient => {
    var _patient$createdAt;
    const date = (_patient$createdAt = patient.createdAt) !== null && _patient$createdAt !== void 0 && _patient$createdAt.toDate ? patient.createdAt.toDate() : new Date(patient.createdAt || '');
    const validDate = !Number.isNaN(date.getTime());
    const key = validDate ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` : 'undated';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(patient);
  });
  if (summary) summary.textContent = `Showing ${list.length} patient${list.length === 1 ? '' : 's'} across ${groups.size} registration date${groups.size === 1 ? '' : 's'}.`;
  const today = todayStr();
  container.innerHTML = [...groups.entries()].map(([day, patients], index) => {
    const label = day === 'undated' ? 'Registration date not recorded' : new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
    return `<details class="card overflow-hidden" ${day === today || index === 0 && !groups.has(today) ? 'open' : ''}>
      <summary class="flex items-center justify-between gap-3 cursor-pointer list-none px-4 py-3 bg-slate-50 hover:bg-teal-50">
        <span class="font-semibold text-slate-800">${esc(label)}</span>
        <span class="flex items-center gap-3"><span class="text-sm text-slate-500">${patients.length} patient${patients.length === 1 ? '' : 's'}</span><span class="badge bg-teal-50 text-teal-800">View records</span></span>
      </summary>
      <div class="overflow-x-auto"><table>
        <thead><tr><th>No.</th><th>Name</th><th>Sex/Age</th><th>Address</th><th>Diagnosis</th><th>Registered</th><th>Actions</th></tr></thead>
        <tbody>${patients.map(patient => {
      const age = patient.age || (patient.dob ? Math.floor((Date.now() - new Date(patient.dob)) / 3.154e10) : '—');
      return `<tr>
            <td>${esc(patient.number || '—')}</td>
            <td><a href="#" onclick="openPatient('${patient.id}');return false" class="text-blue-700 font-medium">${esc(patientName(patient))}</a></td>
            <td>${esc(patient.gender || '—')} / ${esc(age)}</td>
            <td>${esc(patient.address || patient.Address || patient.phone || '—')}</td>
            <td data-patient-diagnosis="${esc(patient.id)}">${esc(patient.consultationDiagnosis || patient.diagnosis || '-')}</td>
            <td>${fmtDate(patient.createdAt)}</td>
            <td><button onclick="openPatient('${patient.id}')" class="text-blue-700 text-sm">Open</button></td>
          </tr>`;
    }).join('')}</tbody>
      </table></div>
    </details>`;
  }).join('');
}
async function generatePatientNumber() {
  const year = new Date().getFullYear();
  const ref = db.collection('counters').doc('patients');
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const n = snap.exists ? (snap.data().last || 0) + 1 : 1;
    tx.set(ref, {
      last: n
    });
    return `P${year}-${String(n).padStart(4, '0')}`;
  });
}
async function newPatientModal() {
  const number = await generatePatientNumber();
  openModal(`
    <h3 class="text-xl font-bold mb-4">Register New Patient</h3>
    <form id="patientForm" onsubmit="savePatient(event)">
      <input type="hidden" id="pf_number" value="${number}">
            <div class="grid grid-cols-2 gap-3">
        <div><label class="label">First Name</label><input id="pf_firstName" class="input"></div>
        <div><label class="label">Last Name</label><input id="pf_lastName" class="input"></div>
        <div><label class="label">Age</label><input id="pf_age" type="number" min="0" max="150" class="input" placeholder="e.g. 35"></div>
        <div><label class="label">Gender</label>
          <select id="pf_gender" class="input"><option value="">—</option><option>Male</option><option>Female</option></select>
        </div>
                <div><label class="label">Address</label><input id="pf_Address" class="input"></div>
        <div><label class="label">Provisional Diagnosis</label><input id="pf_diagnosis" class="input"></div>
        <div><label class="label">Next of Kin</label><input id="pf_kin" class="input"></div>
        <div><label class="label">Next of Kin Phone</label><input id="pf_kinPhone" class="input"></div>
        <div class="col-span-2"><label class="label">Allergies</label><textarea id="pf_allergies" class="input" rows="2"></textarea></div>
        <div class="col-span-2"><label class="label">Chronic Conditions</label><textarea id="pf_chronic" class="input" rows="2"></textarea></div>
      </div>
      <div class="flex justify-end gap-2 mt-4">
        <button type="button" onclick="closeModal()" class="btn btn-secondary">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Patient</button>
      </div>
    </form>
  `);
}
async function savePatient(e) {
  e.preventDefault();
  const data = {
    number: document.getElementById('pf_number').value,
    firstName: document.getElementById('pf_firstName').value.trim(),
    lastName: document.getElementById('pf_lastName').value.trim(),
    age: document.getElementById('pf_age').value,
    gender: document.getElementById('pf_gender').value,
    address: document.getElementById('pf_Address').value.trim(),
    diagnosis: document.getElementById('pf_diagnosis').value.trim(),
    kin: document.getElementById('pf_kin').value.trim(),
    kinPhone: document.getElementById('pf_kinPhone').value.trim(),
    allergies: document.getElementById('pf_allergies').value.trim(),
    chronic: document.getElementById('pf_chronic').value.trim(),
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  };
  const ref = await db.collection('patients').add(data);
  toast('Patient registered', 'success');
  closeModal();
  await refreshPatients();
  renderView('patients');
  setTimeout(() => openPatient(ref.id), 300);
}

// ---------- PATIENT UNIFIED RECORD ----------
async function openPatient(patientId) {
  const pRef = db.collection('patients').doc(patientId);
  const [pDoc, visitsSnap, vitalsSnap, labsSnap, radsSnap, rxSnap, paySnap] = await Promise.all([pRef.get(), db.collection('visits').where('patientId', '==', patientId).get(), db.collection('vitals').where('patientId', '==', patientId).get(), db.collection('labOrders').where('patientId', '==', patientId).get(), db.collection('radiologyOrders').where('patientId', '==', patientId).get(), db.collection('prescriptions').where('patientId', '==', patientId).get(), db.collection('payments').where('patientId', '==', patientId).get()]);
  const p = {
    id: patientId,
    ...pDoc.data()
  };
  const combine = (snap, type) => snap.docs.map(d => ({
    id: d.id,
    _type: type,
    _ts: d.data().createdAt || d.data().date,
    ...d.data()
  }));
  const timeline = [...combine(visitsSnap, 'Visit'), ...combine(vitalsSnap, 'Vitals'), ...combine(labsSnap, 'Lab'), ...combine(radsSnap, 'Radiology'), ...combine(rxSnap, 'Prescription'), ...combine(paySnap, 'Payment')].sort((a, b) => {
    var _a$_ts, _b$_ts;
    const ta = (_a$_ts = a._ts) !== null && _a$_ts !== void 0 && _a$_ts.toDate ? a._ts.toDate() : new Date(a._ts || 0);
    const tb = (_b$_ts = b._ts) !== null && _b$_ts !== void 0 && _b$_ts.toDate ? b._ts.toDate() : new Date(b._ts || 0);
    return tb - ta;
  });
  openModal(`
    <div class="flex justify-between items-start mb-4">
      <div>
        <h3 class="text-2xl font-bold">${esc(patientName(p))}</h3>
        <p class="text-gray-500 text-sm">${esc(p.number || '')} · ${esc(p.gender || '')} · ${p.age ? esc(p.age) + ' yrs' : esc(p.dob || '')} · ${esc(p.address || '')}</p>
      </div>
      <button onclick="closeModal()" class="btn btn-secondary">Close</button>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
      <div class="card p-3 text-sm">
        <div><b>Blood:</b> ${esc(p.bloodGroup || '—')}</div>
        <div><b>Address:</b> ${esc(p.address || '—')}</div>
        <div><b>Next of kin:</b> ${esc(p.kin || '—')} ${esc(p.kinPhone || '')}</div>
      </div>
      <div class="card p-3 text-sm">
        <div><b>Allergies:</b> ${esc(p.allergies || 'None recorded')}</div>
        <div><b>Chronic:</b> ${esc(p.chronic || 'None recorded')}</div>
      </div>
    </div>

    <div class="flex flex-wrap gap-2 mb-4">
      <button onclick="closeModal();goNurse('${patientId}')" class="btn btn-primary text-sm">+ Vitals</button>
      <button onclick="closeModal();goConsult('${patientId}')" class="btn btn-primary text-sm">+ Consultation</button>
      <button onclick="closeModal();goReferral('${patientId}')" class="btn btn-primary text-sm">+ Referral</button>
      <button onclick="closeModal();goLab('${patientId}')" class="btn btn-primary text-sm">+ Lab Order</button>
      <button onclick="closeModal();goRadiology('${patientId}')" class="btn btn-primary text-sm">+ Radiology</button>
      <button onclick="closeModal();goPharmacy('${patientId}')" class="btn btn-primary text-sm">+ Prescription</button>
      <button onclick="closeModal();goPayment('${patientId}')" class="btn btn-primary text-sm">+ Payment</button>
      <button onclick="closeModal();goPatientInvoices('${patientId}')" class="btn btn-secondary text-sm">📄 Invoices</button>
      <button onclick="printPatientCard('${patientId}')" class="btn btn-secondary text-sm">🆔 ID Card</button>
      <button onclick="printPatientReport('${patientId}')" class="btn btn-secondary text-sm">🖨 Print Full Report</button>
    </div>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
  <div class="card p-3">
    <div id="vg_weight"></div>
  </div>
  <div class="card p-3">
    <div id="vg_bp"></div>
  </div>
</div>
    <h4 class="font-semibold mb-2">Clinical Timeline</h4>
    <div class="border rounded max-h-96 overflow-y-auto">
      ${timeline.length ? timeline.map(t => `
        <div class="p-3 border-b text-sm hover:bg-gray-50" onclick="openEvent('${t._type}','${t.id}')" style="cursor:pointer">
          <span class="badge bg-blue-100 text-blue-700">${t._type}</span>
          <span class="text-gray-500 ml-2">${fmtDate(t._ts)}</span>
          <span class="ml-2 text-gray-700">${esc(t.summary || t.complaint || t.study || t.reason || (t.items ? t.items.map(i => i.name).join(', ') : '') || t.mode || '')}</span>
        </div>
      `).join('') : '<div class="p-4 text-gray-400 text-center">No events yet.</div>'}
    </div>
  `, 'max-w-4xl');
  // Draw vitals graphs from already-fetched vitals
  const vitalsArr = vitalsSnap.docs.map(d => d.data());
  drawVitalsChart('vg_weight', vitalsArr, 'weight', '#2563eb', 'Weight', 'kg');
  // For BP: split "120/80" into systolic
  const bpArr = vitalsArr.map(v => {
    if (!v.bp || typeof v.bp !== 'string' || !v.bp.includes('/')) return v;
    return {
      ...v,
      systolic: v.bp.split('/')[0]
    };
  });
  drawVitalsChart('vg_bp', bpArr, 'systolic', '#dc2626', 'Systolic BP', 'mmHg');
}
function printReportValue(value) {
  if (value == null || value === '') return '—';
  if (value !== null && value !== void 0 && value.toDate) return fmtDate(value);
  if (Array.isArray(value)) return value.length ? value.map(item => typeof item === 'object' && item !== null ? Object.entries(item).map(([key, val]) => `${key}: ${printReportValue(val)}`).join(', ') : printReportValue(item)).join('; ') : '—';
  if (typeof value === 'object') return Object.entries(value).map(([key, val]) => `${key}: ${printReportValue(val)}`).join('; ');
  return String(value);
}
function reportProviderId(data) {
  return data.providerId || data.completedBy || data.doctorId || data.prescriberId || data.createdBy || data.recordedBy || data.authorId || '';
}
async function loadReportProviderNames(sections) {
  const ids = [...new Set(sections.flatMap(section => section.rows).flatMap(record => [reportProviderId(record.data), record.data.dispensedBy]).map(id => String(id || '').trim()).filter(Boolean))];
  const names = {};
  await Promise.all(ids.map(async id => {
    try {
      const snap = await db.collection('users').doc(id).get({
        source: 'server'
      });
      if (!snap.exists) return;
      const profile = snap.data();
      names[id] = profile.name || profile.fullName || profile.email || '';
    } catch (error) {
      console.warn('Provider name could not be loaded for a report record.');
    }
  }));
  return names;
}
function printReportRows(records, providerNames = {}, showProvider = true) {
  if (!records.length) return '<p class="muted">No records recorded.</p>';
  return `<table><thead><tr><th>Date</th>${showProvider ? '<th>Provider</th>' : ''}<th>Record</th></tr></thead><tbody>${records.map(record => {
    const data = record.data;
    const date = data.createdAt || data.date || data.updatedAt;
    const providerId = reportProviderId(data);
    const provider = data.providerName || data.doctorName || data.prescriberName || providerNames[providerId] || '—';
    const dispensedBy = data.dispensedByName || providerNames[data.dispensedBy] || '';
    const fields = Object.entries(data).filter(([key, value]) => !['patientId', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'providerId', 'providerName', 'providerRole', 'doctorId', 'doctorName', 'prescriberId', 'prescriberName', 'dispensedBy', 'dispensedByName', 'completedBy', 'calledBy', 'seenBy', 'cancelledBy', 'postponedBy', 'recordedBy', 'authorId', 'role'].includes(key) && value != null && value !== '').map(([key, value]) => `<li><b>${esc(key.replace(/([A-Z])/g, ' $1').replace(/^./, letter => letter.toUpperCase()))}:</b> ${esc(printReportValue(value))}</li>`).join('');
    const dispensedLine = dispensedBy ? `<li><b>Dispensed by:</b> ${esc(dispensedBy)}</li>` : '';
    return `<tr><td>${esc(date ? fmtDate(date) : '—')}</td>${showProvider ? `<td>${esc(provider)}</td>` : ''}<td><ul>${dispensedLine}${fields || (dispensedLine ? '' : '<li>No details recorded.</li>')}</ul></td></tr>`;
  }).join('')}</tbody></table>`;
}
async function printPatientReport(patientId) {
  try {
    const collections = [['Appointments', 'appointments'], ['Clinic visits', 'visits'], ['Consultations', 'consultations'], ['Vitals and triage', 'vitals'], ['Referrals', 'referrals'], ['Laboratory', 'labOrders'], ['Radiology', 'radiologyOrders'], ['Prescriptions', 'prescriptions'], ['Orthopedics', 'orthoCases'], ['Payments', 'payments'], ['Invoices', 'invoices']];
    const [patientSnap, ...recordSnaps] = await Promise.all([db.collection('patients').doc(patientId).get({
      source: 'server'
    }), ...collections.map(([, collection]) => db.collection(collection).where('patientId', '==', patientId).get({
      source: 'server'
    }))]);
    if (!patientSnap.exists) throw new Error('Patient not found.');
    const patient = {
      id: patientSnap.id,
      ...patientSnap.data()
    };
    const records = collections.map(([label], index) => ({
      label,
      rows: recordSnaps[index].docs.map(doc => ({
        id: doc.id,
        data: doc.data()
      })).sort((a, b) => {
        var _a$data$createdAt, _b$data$createdAt;
        const at = (_a$data$createdAt = a.data.createdAt) !== null && _a$data$createdAt !== void 0 && _a$data$createdAt.toDate ? a.data.createdAt.toDate() : new Date(a.data.createdAt || a.data.date || 0);
        const bt = (_b$data$createdAt = b.data.createdAt) !== null && _b$data$createdAt !== void 0 && _b$data$createdAt.toDate ? b.data.createdAt.toDate() : new Date(b.data.createdAt || b.data.date || 0);
        return at - bt;
      })
    }));
    const providerNames = await loadReportProviderNames(records);
    const total = records.reduce((sum, section) => sum + section.rows.length, 0);
    const profile = [['Patient number', patient.number], ['Gender', patient.gender], ['Age', patient.age ? `${patient.age} years` : patient.dob], ['Phone', patient.phone], ['Address', patient.address], ['Blood group', patient.bloodGroup], ['Allergies', patient.allergies], ['Chronic conditions', patient.chronic], ['Provisional diagnosis', patient.diagnosis], ['Next of kin', patient.kin], ['Next of kin phone', patient.kinPhone]].filter(([, value]) => value != null && value !== '').map(([label, value]) => `<tr><th>${esc(label)}</th><td>${esc(printReportValue(value))}</td></tr>`).join('');
    const content = `
      <header class="report-head"><img src="logo.png" alt="StraightUpMedical"><div><h1>StraightUpMedical</h1><p>Individual Patient Medical Report</p></div></header>
      <h2>${esc(patientName(patient))}</h2>
      <p class="muted">Generated ${esc(new Date().toLocaleString())} · ${total} records and visits</p>
      <h3>Patient details</h3><table><tbody>${profile || '<tr><td>No additional details recorded.</td></tr>'}</tbody></table>
      ${records.map(section => `<section><h3>${esc(section.label)} (${section.rows.length})</h3>${printReportRows(section.rows, providerNames, !['Payments', 'Invoices'].includes(section.label))}</section>`).join('')}`;
    printElement(content);
  } catch (error) {
    console.error('Patient report could not be prepared:', error);
    toast(error.message || 'Could not prepare this patient report.', 'error');
  }
}
function appendProgramReportButton(container, collectionName, patientId, sections, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-secondary text-sm';
  button.textContent = '🖨 Print Full Patient Report';
  button.onclick = () => printProgramPatientReport(collectionName, patientId, sections, label);
  container.append(button);
}
async function printProgramPatientReport(collectionName, patientId, sections, label) {
  try {
    const role = CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role;
    const readable = Object.entries(sections).filter(([, section]) => section.read.includes(role));
    const [patientSnap, ...sectionSnaps] = await Promise.all([db.collection(collectionName).doc(patientId).get({
      source: 'server'
    }), ...readable.map(([key]) => db.collection(collectionName).doc(patientId).collection(key).orderBy('createdAt', 'asc').get({
      source: 'server'
    }))]);
    if (!patientSnap.exists) throw new Error('Patient not found.');
    const patient = patientSnap.data();
    const name = `${patient.firstName || ''} ${patient.lastName || ''}`.trim() || patient.id || patientId;
    const recordSections = readable.map(([key, section], index) => ({
      label: section.label,
      rows: sectionSnaps[index].docs.map(doc => ({
        id: doc.id,
        data: doc.data()
      }))
    }));
    const providerNames = await loadReportProviderNames(recordSections);
    let fundsHtml = '';
    if (collectionName === 'contracts' && ['admin', 'cashier'].includes(role)) {
      const fundsSnap = await db.collection('contracts').doc(patientId).collection('funds').orderBy('createdAt', 'asc').get({
        source: 'server'
      });
      const funds = fundsSnap.docs.map(doc => ({
        id: doc.id,
        data: doc.data()
      }));
      const balance = funds.reduce((sum, item) => sum + (item.data.kind === 'funding' ? Number(item.data.amount || 0) : -Number(item.data.amount || 0)), 0);
      fundsHtml = `<section><h3>Contract account · Balance KES ${Math.abs(balance).toLocaleString()} ${balance < 0 ? 'owed' : 'available'}</h3>${printReportRows(funds, {}, false)}</section>`;
    }
    const profile = Object.entries(patient).filter(([key, value]) => !['createdBy', 'createdAt'].includes(key) && value != null && value !== '').map(([key, value]) => `<tr><th>${esc(key.replace(/([A-Z])/g, ' $1').replace(/^./, letter => letter.toUpperCase()))}</th><td>${esc(printReportValue(value))}</td></tr>`).join('');
    const total = recordSections.reduce((sum, section) => sum + section.rows.length, 0);
    const content = `
      <header class="report-head"><img src="logo.png" alt="StraightUpMedical"><div><h1>StraightUpMedical</h1><p>${esc(label)} · Individual Patient Medical Report</p></div></header>
      <h2>${esc(name)}</h2><p class="muted">Generated ${esc(new Date().toLocaleString())} · ${total} care records</p>
      <h3>Registration details</h3><table><tbody>${profile || '<tr><td>No additional details recorded.</td></tr>'}</tbody></table>
      ${recordSections.map(section => `<section><h3>${esc(section.label)} (${section.rows.length})</h3>${printReportRows(section.rows, providerNames, !section.label.toLowerCase().includes('billing'))}</section>`).join('')}
      ${fundsHtml}`;
    printElement(content);
  } catch (error) {
    console.error('Program patient report could not be prepared:', error);
    toast(error.message || 'Could not prepare this patient report.', 'error');
  }
}
function goNurse(pid) {
  renderView('nurse');
  setTimeout(() => nurseSelectPatient(pid), 100);
}
function goConsult(pid) {
  renderView('consultation');
  setTimeout(() => consultSelectPatient(pid), 100);
}
function goLab(pid) {
  renderView('lab');
  setTimeout(() => labSelectPatient(pid), 100);
}
function goRadiology(pid) {
  renderView('radiology');
  setTimeout(() => radSelectPatient(pid), 100);
}
function goPharmacy(pid) {
  renderView('pharmacy');
  setTimeout(() => pharmSelectPatient(pid), 100);
}
function goPayment(pid) {
  renderView('payments');
  setTimeout(() => paySelectPatient(pid), 100);
}
function goReferral(pid) {
  renderView('referral');
  setTimeout(() => referralSelectPatient(pid), 100);
}
async function goPatientInvoices(pid) {
  const snap = await db.collection('invoices').where('patientId', '==', pid).orderBy('createdAt', 'desc').get();
  const items = snap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Invoices</h3>
      <button onclick="closeModal()" class="btn btn-secondary">Close</button>
    </div>
    ${items.length ? `<table><thead><tr>
      <th>#</th><th>Date</th><th>Total</th><th>Paid</th><th>Balance</th><th>Status</th><th></th>
    </tr></thead><tbody>
      ${items.map(i => {
    const bal = Math.max(0, (i.total || 0) - (i.paid || 0));
    return `<tr>
          <td>${esc(i.number || 'DRAFT')}</td>
          <td>${esc(i.date || '')}</td>
          <td>KES ${(i.total || 0).toLocaleString()}</td>
          <td>KES ${(i.paid || 0).toLocaleString()}</td>
          <td class="${bal > 0 ? 'text-red-600 font-bold' : ''}">KES ${bal.toLocaleString()}</td>
          <td>${esc(i.status || 'draft')}</td>
          <td><button onclick="closeModal();invoiceView('${i.id}')" class="text-blue-600 text-sm">Open</button></td>
        </tr>`;
  }).join('')}
    </tbody></table>` : '<p class="text-gray-400">No invoices for this patient.</p>'}
  `, 'max-w-3xl');
}
async function openEvent(type, id) {
  const collMap = {
    Visit: 'visits',
    Vitals: 'vitals',
    Lab: 'labOrders',
    Radiology: 'radiologyOrders',
    Prescription: 'prescriptions',
    Payment: 'payments'
  };
  const collection = collMap[type];
  if (!collection) return toast('Record type unavailable', 'error');
  const snap = await db.collection(collection).doc(id).get();
  if (!snap.exists) return toast('Record not found', 'error');
  const d = snap.data();
  const patient = CACHE.patients.find(p => p.id === d.patientId);
  const date = d.completedAt || d.date || d.createdAt;
  const hiddenFields = new Set(['patientId', 'createdAt', 'updatedAt', 'completedAt', 'completedBy', 'orderedBy', 'visitId', 'createdBy', 'updatedBy', 'providerId', 'doctorId', 'recordedBy', 'authorId', 'id']);
  const labelFor = key => key.replace(/([A-Z])/g, ' $1').replace(/^./, ch => ch.toUpperCase());
  let body = '';
  if (type === 'Lab') {
    const tests = Array.isArray(d.tests) ? d.tests : [];
    body = `
      <div class="grid grid-cols-2 gap-2 mb-4 text-sm">
        <div><span class="text-gray-500">Patient</span><div class="font-semibold">${esc(patient ? patientName(patient) : '—')}</div></div>
        <div><span class="text-gray-500">Date</span><div class="font-semibold">${date ? fmtDate(date) : '—'}</div></div>
      </div>
      <div class="overflow-x-auto"><table>
        <thead><tr><th>Test</th><th>Result</th><th>Unit</th><th>Reference</th><th>Flag</th></tr></thead>
        <tbody>${tests.length ? tests.map(test => {
      const flag = String(test.flag || '');
      const flagClass = flag.toLowerCase() === 'normal' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700';
      return `<tr>
            <td>${esc(test.name || 'Lab test')}</td>
            <td><b>${esc(test.result || '—')}</b></td>
            <td>${esc(test.unit || '—')}</td>
            <td>${esc(test.range || test.normalText || '—')}</td>
            <td>${flag ? `<span class="badge ${flagClass}">${esc(flag)}</span>` : '—'}</td>
          </tr>`;
    }).join('') : '<tr><td colspan="5">No test details recorded.</td></tr>'}</tbody>
      </table></div>
      ${d.labNotes || d.notes ? `<div class="mt-4"><b>Notes</b><p class="whitespace-pre-wrap mt-1">${esc(d.labNotes || d.notes)}</p></div>` : ''}
    `;
  } else {
    const rows = Object.entries(d).filter(([key, value]) => !hiddenFields.has(key) && value != null && value !== '').map(([key, value]) => {
      let display;
      if (value !== null && value !== void 0 && value.toDate) display = fmtDate(value);else if (Array.isArray(value)) display = value.map(item => {
        if (item == null) return '';
        if (typeof item !== 'object') return String(item);
        return [item.name, item.result, item.dose, item.quantity].filter(Boolean).join(' · ') || 'Details recorded';
      }).filter(Boolean).join('; ');else if (typeof value === 'object') display = Object.entries(value).map(([k, v]) => `${labelFor(k)}: ${v == null ? '' : String(v)}`).join(' · ');else display = String(value);
      return `<tr><td class="font-medium">${esc(labelFor(key))}</td><td>${esc(display || '—')}</td></tr>`;
    }).join('');
    body = `<table><tbody>${rows || '<tr><td>No details recorded.</td></tr>'}</tbody></table>`;
  }
  openModal(`
    <div class="flex justify-between items-start mb-4">
      <div><h3 class="text-xl font-bold">${type === 'Lab' ? 'Lab Report' : esc(type)}</h3>
      ${patient ? `<p class="text-sm text-gray-500">${esc(patientName(patient))}</p>` : ''}</div>
      <button onclick="closeModal()" class="btn btn-secondary">Close</button>
    </div>
    ${body}
  `, 'max-w-4xl');
}
// ============================================================
// SHARED HELPERS
// ============================================================
async function getOrCreateTodayVisit(patientId) {
  const today = todayStr();
  const snap = await db.collection('visits').where('patientId', '==', patientId).where('date', '==', today).limit(1).get();
  if (!snap.empty) return {
    id: snap.docs[0].id,
    ...snap.docs[0].data()
  };
  const ref = await db.collection('visits').add({
    patientId,
    date: today,
    status: 'open',
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    createdBy: CURRENT_USER.uid
  });
  return {
    id: ref.id,
    patientId,
    date: today,
    status: 'open'
  };
}
function patientPicker(inputId, onPick) {
  const input = document.getElementById(inputId);
  const list = document.getElementById(inputId + '_list');
  input.oninput = () => {
    const q = input.value.toLowerCase();
    if (!q) {
      list.innerHTML = '';
      return;
    }
    const hits = CACHE.patients.filter(p => patientName(p).toLowerCase().includes(q) || (p.number || '').toLowerCase().includes(q) || (p.phone || '').includes(q)).slice(0, 8);
    list.innerHTML = hits.map(p => `<div class="p-2 hover:bg-blue-50 cursor-pointer border-b" onclick='pickPatient("${p.id}")'>
         <b>${esc(patientName(p))}</b> <span class="text-gray-500 text-xs">${esc(p.number || '')} · ${esc(p.phone || '')}</span>
       </div>`).join('');
    window.pickPatient = id => {
      const p = CACHE.patients.find(x => x.id === id);
      input.value = patientName(p);
      input.dataset.patientId = id;
      list.innerHTML = '';
      onPick(p);
    };
  };
}
function selectedPatient(inputId) {
  var _document$getElementB3;
  const id = (_document$getElementB3 = document.getElementById(inputId)) === null || _document$getElementB3 === void 0 ? void 0 : _document$getElementB3.dataset.patientId;
  return id ? CACHE.patients.find(p => p.id === id) : null;
}

// ============================================================
// NURSE / TRIAGE MODULE
// ============================================================
async function viewNurse(c) {
  await refreshPatients();
  const today = todayStr();
  const [visitsSnap, vitalsSnap] = await Promise.all([db.collection('visits').where('date', '==', today).get(), db.collection('vitals').where('date', '==', today).get()]);
  const triaged = new Set(vitalsSnap.docs.map(d => d.data().patientId));
  const queue = visitsSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  })).map(v => ({
    ...v,
    patient: CACHE.patients.find(p => p.id === v.patientId)
  })).filter(v => v.patient);
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4">
      <h2 class="text-2xl font-bold">Nurse / Triage</h2>
      <button onclick="nurseNewVitalsModal()" class="btn btn-primary">+ Record Vitals</button>
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Today's Queue (${queue.length})</h3>
      ${queue.length ? `<table><thead><tr><th>Patient</th><th>No.</th><th>Status</th><th>Action</th></tr></thead><tbody>
        ${queue.map(v => `<tr>
          <td>${esc(patientName(v.patient))}</td>
          <td>${esc(v.patient.number || '')}</td>
          <td>${triaged.has(v.patientId) ? '<span class="badge bg-green-100 text-green-700">Vitals done</span>' : '<span class="badge bg-yellow-100 text-yellow-700">Awaiting vitals</span>'}</td>
          <td><button onclick="nurseNewVitalsModal('${v.patientId}')" class="text-blue-600 text-sm">Record vitals</button></td>
        </tr>`).join('')}
      </tbody></table>` : '<p class="text-gray-400">No patients in queue today.</p>'}
    </div>

    <div class="card p-4">
      <h3 class="font-semibold mb-2">Recent Vitals (today)</h3>
      ${vitalsSnap.size ? `<table><thead><tr>
        <th>Time</th><th>Patient</th><th>BP</th><th>Pulse</th><th>Temp</th><th>SpO₂</th><th>Wt</th><th>BMI</th>
      </tr></thead><tbody>
        ${vitalsSnap.docs.map(d => {
    const v = d.data();
    const p = CACHE.patients.find(x => x.id === v.patientId);
    return `<tr>
            <td>${fmtDate(v.createdAt)}</td>
            <td>${esc(p ? patientName(p) : '—')}</td>
            <td>${esc(v.bp || '—')}</td><td>${esc(v.pulse || '—')}</td>
            <td>${esc(v.temp || '—')}</td><td>${esc(v.spo2 || '—')}</td>
            <td>${esc(v.weight || '—')}</td><td>${esc(v.bmi || '—')}</td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No vitals recorded yet today.</p>'}
    </div>`;
}
function nurseSelectPatient(pid) {
  nurseNewVitalsModal(pid);
}
function nurseNewVitalsModal(pid) {
  openModal(`
    <h3 class="text-xl font-bold mb-4">Record Vitals</h3>
    <div class="mb-3">
      <label class="label">Patient *</label>
      <input id="nv_patient" class="input" placeholder="Type name, phone or number…" ${pid ? 'disabled' : ''}>
      <div id="nv_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>
    <div class="grid grid-cols-2 md:grid-cols-3 gap-3">
      <div><label class="label">BP (mmHg)</label><input id="nv_bp" class="input" placeholder="120/80"></div>
      <div><label class="label">Pulse (bpm)</label><input id="nv_pulse" type="number" class="input"></div>
      <div><label class="label">Temperature (°C)</label><input id="nv_temp" type="number" step="0.1" class="input"></div>
      <div><label class="label">Weight (kg)</label><input id="nv_weight" type="number" step="0.1" class="input" oninput="calcBMI()"></div>
      <div><label class="label">Height (cm)</label><input id="nv_height" type="number" class="input" oninput="calcBMI()"></div>
      <div><label class="label">BMI</label><input id="nv_bmi" class="input" readonly></div>
      <div><label class="label">SpO₂ (%)</label><input id="nv_spo2" type="number" class="input"></div>
      <div><label class="label">Resp. Rate</label><input id="nv_rr" type="number" class="input"></div>
      <div><label class="label">Blood Sugar</label><input id="nv_sugar" class="input" placeholder="mmol/L"></div>
      <div class="col-span-2 md:col-span-3"><label class="label">Nurse Notes / Complaint</label>
        <textarea id="nv_notes" class="input" rows="2"></textarea></div>
    </div>
    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveVitals()" class="btn btn-primary">Save Vitals</button>
    </div>
  `);
  patientPicker('nv_patient', () => {});
  if (pid) {
    const p = CACHE.patients.find(x => x.id === pid);
    if (p) {
      const inp = document.getElementById('nv_patient');
      inp.value = patientName(p);
      inp.dataset.patientId = pid;
    }
  }
}
function calcBMI() {
  const w = parseFloat(document.getElementById('nv_weight').value);
  const h = parseFloat(document.getElementById('nv_height').value) / 100;
  const bmi = w && h ? (w / (h * h)).toFixed(1) : '';
  document.getElementById('nv_bmi').value = bmi;
}
async function saveVitals() {
  const inp = document.getElementById('nv_patient');
  const patientId = inp.dataset.patientId;
  if (!patientId) return toast('Select a patient', 'error');
  const visit = await getOrCreateTodayVisit(patientId);
  await db.collection('vitals').add({
    patientId,
    visitId: visit.id,
    date: todayStr(),
    bp: document.getElementById('nv_bp').value.trim(),
    pulse: document.getElementById('nv_pulse').value,
    temp: document.getElementById('nv_temp').value,
    weight: document.getElementById('nv_weight').value,
    height: document.getElementById('nv_height').value,
    bmi: document.getElementById('nv_bmi').value,
    spo2: document.getElementById('nv_spo2').value,
    rr: document.getElementById('nv_rr').value,
    sugar: document.getElementById('nv_sugar').value.trim(),
    notes: document.getElementById('nv_notes').value.trim(),
    recordedBy: CURRENT_USER.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast('Vitals saved', 'success');
  closeModal();
  renderView('nurse');
}

// ============================================================
// CONSULTATION MODULE
// ============================================================
let CONSULT_DATE = new Date().toISOString().slice(0, 10); // default: today
let CONSULT_SHOW_ALL = false;
async function viewConsultation(c) {
  await refreshPatients();
  const today = todayStr();

  // Build query based on filter
  let consSnap;
  if (CONSULT_SHOW_ALL) {
    consSnap = await db.collection('consultations').orderBy('createdAt', 'desc').limit(200).get();
  } else {
    consSnap = await db.collection('consultations').where('date', '==', CONSULT_DATE).get();
  }
  const vitalsSnap = await db.collection('vitals').where('date', '==', CONSULT_SHOW_ALL ? today : CONSULT_DATE).get();
  const consultDate = CONSULT_SHOW_ALL ? today : CONSULT_DATE;
  const consulted = new Set(consSnap.docs.map(d => d.data().patientId));
  const todayVitals = vitalsSnap.docs.map(d => d.data());
  const waiting = todayVitals.filter(v => !consulted.has(v.patientId)).map(v => CACHE.patients.find(p => p.id === v.patientId)).filter(Boolean);
  const consDocs = consSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  const yesterday = new Date(consultDate);
  yesterday.setDate(yesterday.getDate() - 1);
  const tomorrow = new Date(consultDate);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const yStr = yesterday.toISOString().slice(0, 10);
  const tStr = tomorrow.toISOString().slice(0, 10);
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4 flex-wrap gap-2">
      <h2 class="text-2xl font-bold">Consultation</h2>
      <button onclick="consultNewModal()" class="btn btn-primary">+ New Consultation</button>
    </div>

    <div class="card p-4 mb-4">
      <div class="flex gap-2 items-center flex-wrap">
        <button onclick="consultJump('${yStr}')" class="btn btn-secondary text-sm" ${CONSULT_SHOW_ALL ? 'disabled' : ''}>← Prev</button>
        <button onclick="consultJump('${today}')" class="btn btn-secondary text-sm" ${CONSULT_SHOW_ALL ? 'disabled' : ''}>Today</button>
        <button onclick="consultJump('${tStr}')" class="btn btn-secondary text-sm" ${CONSULT_SHOW_ALL ? 'disabled' : ''}>Next →</button>
        <input type="date" class="input" style="width:auto" value="${consultDate}" onchange="consultJump(this.value)" ${CONSULT_SHOW_ALL ? 'disabled' : ''}>
        <button onclick="consultToggleAll()" class="btn ${CONSULT_SHOW_ALL ? 'btn-primary' : 'btn-secondary'} text-sm">
          ${CONSULT_SHOW_ALL ? '✓ Showing all dates' : 'Show all dates'}
        </button>
      </div>
    </div>

    <div id="doctorAppointmentReminders"></div>
    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Waiting for Doctor (${waiting.length})</h3>
      ${waiting.length ? `<table><thead><tr><th>Patient</th><th>No.</th><th>Vitals</th><th>Action</th></tr></thead><tbody>
        ${waiting.map(p => {
    const v = todayVitals.find(x => x.patientId === p.id);
    return `<tr>
            <td>${esc(patientName(p))}</td>
            <td>${esc(p.number || '')}</td>
            <td class="text-xs text-gray-600">BP ${esc((v === null || v === void 0 ? void 0 : v.bp) || '—')} · T ${esc((v === null || v === void 0 ? void 0 : v.temp) || '—')} · P ${esc((v === null || v === void 0 ? void 0 : v.pulse) || '—')}</td>
            <td><button onclick="consultNewModal('${p.id}')" class="text-blue-600 text-sm">Consult</button></td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No patients waiting.</p>'}
    </div>

    <div class="card p-4">
      <h3 class="font-semibold mb-2">
        ${CONSULT_SHOW_ALL ? `All Consultations (${consDocs.length})` : `Consultations — ${esc(consultDate)} (${consDocs.length})`}
      </h3>
      ${consDocs.length ? `<div class="max-h-[600px] overflow-y-auto"><table><thead><tr>
        <th>Date</th><th>Time</th><th>Patient</th><th>Diagnosis</th><th></th>
      </tr></thead><tbody>
        ${consDocs.map(x => {
    var _x$createdAt;
    const p = CACHE.patients.find(y => y.id === x.patientId);
    const ts = (_x$createdAt = x.createdAt) !== null && _x$createdAt !== void 0 && _x$createdAt.toDate ? x.createdAt.toDate() : new Date(x.createdAt || 0);
    const dateOnly = ts.toISOString().slice(0, 10);
    const timeOnly = ts.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit'
    });
    return `<tr>
            <td class="text-xs text-gray-500">${esc(x.date || dateOnly)}</td>
            <td class="text-xs text-gray-500">${esc(timeOnly)}</td>
            <td>${esc(p ? patientName(p) : '—')}</td>
            <td>${esc(x.diagnosis || '—')}</td>
            <td class="whitespace-nowrap">
              <button onclick="consultView('${x.id}')" class="text-blue-600 text-sm">View</button>
              <button onclick="consultEdit('${x.id}')" class="text-blue-600 text-sm ml-2">Edit</button>
              <button onclick="consultDelete('${x.id}')" class="text-red-600 text-sm ml-2">Delete</button>
            </td>
          </tr>`;
  }).join('')}
      </tbody></table></div>` : '<p class="text-gray-400">No consultations for this period.</p>'}
    </div>`;
  renderAppointmentReminders(c.querySelector('#doctorAppointmentReminders'));
}
function consultJump(d) {
  CONSULT_DATE = d;
  CONSULT_SHOW_ALL = false;
  viewConsultation(document.getElementById('mainContent'));
}
function consultToggleAll() {
  CONSULT_SHOW_ALL = !CONSULT_SHOW_ALL;
  if (!CONSULT_SHOW_ALL) CONSULT_DATE = todayStr();
  viewConsultation(document.getElementById('mainContent'));
}
function consultSelectPatient(pid) {
  consultNewModal(pid);
}
async function consultNewModal(pid) {
  let vitalsHtml = '';
  if (pid) {
    const vs = await db.collection('vitals').where('patientId', '==', pid).where('date', '==', todayStr()).limit(1).get();
    if (!vs.empty) {
      const v = vs.docs[0].data();
      vitalsHtml = `<div class="bg-blue-50 border border-blue-200 rounded p-3 mb-3 text-sm">
        <b>Today's Vitals:</b> BP ${esc(v.bp || '—')} · Pulse ${esc(v.pulse || '—')} · Temp ${esc(v.temp || '—')}°C · SpO₂ ${esc(v.spo2 || '—')}% · Wt ${esc(v.weight || '—')}kg · BMI ${esc(v.bmi || '—')}
        ${v.notes ? `<div class="mt-1"><b>Nurse notes:</b> ${esc(v.notes)}</div>` : ''}
      </div>`;
    }
  }
  openModal(`
    <h3 class="text-xl font-bold mb-4">Consultation</h3>
    <div class="mb-3">
      <label class="label">Patient *</label>
      <input id="cs_patient" class="input" placeholder="Type name, phone or number…" ${pid ? 'disabled' : ''}>
      <div id="cs_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>
    ${vitalsHtml}

    <div class="grid grid-cols-1 gap-3">
      <div><label class="label">Chief Complaints </label><textarea id="cs_complaint" class="input" rows="2"></textarea></div>
      <div><label class="label">History (past medical / surgical / drug)</label><textarea id="cs_history" class="input" rows="2"></textarea></div>
      <div><label class="label">Physical Examination</label><textarea id="cs_exam" class="input" rows="2"></textarea></div>
      <div><label class="label">Investigations Planned</label><textarea id="cs_investigations" class="input" rows="2" placeholder="e.g. CBC, Urinalysis, CXR"></textarea></div>
      <div><label class="label">Diagnosis</label><input id="cs_diagnosis" class="input"></div>
      <div><label class="label">Treatment Plan</label><textarea id="cs_treatment" class="input" rows="2"></textarea></div>
      <div><label class="label">Follow-up Date</label><input id="cs_followup" type="date" class="input"></div>
    </div>

    <div class="flex justify-between items-center mt-4">
      <div class="flex gap-2">
        <button onclick="consultOrderLab()" class="btn btn-secondary text-sm">🔬 Order Lab</button>
        <button onclick="consultOrderRadiology()" class="btn btn-secondary text-sm">🩻 Order Imaging</button>
        <button onclick="consultPrescribe()" class="btn btn-secondary text-sm">💊 Prescribe</button>
      </div>
      <div class="flex gap-2">
        <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
        <button onclick="saveConsultation()" class="btn btn-primary">Save Consultation</button>
      </div>
    </div>
  `, 'max-w-3xl');
  patientPicker('cs_patient', () => {});
  if (pid) {
    const p = CACHE.patients.find(x => x.id === pid);
    if (p) {
      const inp = document.getElementById('cs_patient');
      inp.value = patientName(p);
      inp.dataset.patientId = pid;
    }
  }
}
function consultOrderLab() {
  const inp = document.getElementById('cs_patient');
  const pid = inp.dataset.patientId;
  if (!pid) return toast('Select patient first', 'error');
  closeModal();
  renderView('lab');
  setTimeout(() => labSelectPatient(pid), 100);
}
function consultOrderRadiology() {
  const inp = document.getElementById('cs_patient');
  const pid = inp.dataset.patientId;
  if (!pid) return toast('Select patient first', 'error');
  closeModal();
  renderView('radiology');
  setTimeout(() => radSelectPatient(pid), 100);
}
function consultPrescribe() {
  const inp = document.getElementById('cs_patient');
  const pid = inp.dataset.patientId;
  if (!pid) return toast('Select patient first', 'error');
  closeModal();
  renderView('pharmacy');
  setTimeout(() => pharmSelectPatient(pid), 100);
}
async function saveConsultation() {
  const inp = document.getElementById('cs_patient');
  const patientId = inp.dataset.patientId;
  if (!patientId) return toast('Select a patient', 'error');
  const diagnosis = document.getElementById('cs_diagnosis').value.trim();
  const visit = await getOrCreateTodayVisit(patientId);
  await db.collection('consultations').add({
    patientId,
    visitId: visit.id,
    date: todayStr(),
    complaint: document.getElementById('cs_complaint').value.trim(),
    history: document.getElementById('cs_history').value.trim(),
    exam: document.getElementById('cs_exam').value.trim(),
    investigations: document.getElementById('cs_investigations').value.trim(),
    diagnosis,
    treatment: document.getElementById('cs_treatment').value.trim(),
    followUp: document.getElementById('cs_followup').value,
    doctorId: CURRENT_USER.uid,
    doctorName: CURRENT_USER.name || CURRENT_USER.email,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast('Consultation saved', 'success');
  closeModal();
  renderView('consultation');
}
let clinicPrintReturnFocus = null;
function closeClinicPrintPreview() {
  const helper = document.getElementById('printHelper');
  helper.replaceChildren();
  document.body.classList.remove('print-preview-open', 'printing-report');
  focusClinicElement(clinicPrintReturnFocus);
  clinicPrintReturnFocus = null;
}
function printElement(selectorOrHtml) {
  let html = '';
  if (typeof selectorOrHtml === 'string' && selectorOrHtml.trim().startsWith('<')) {
    html = selectorOrHtml;
  } else if (typeof selectorOrHtml === 'string') {
    const element = document.querySelector(selectorOrHtml);
    if (element) html = element.innerHTML;
  } else if (selectorOrHtml instanceof HTMLElement) {
    html = selectorOrHtml.innerHTML;
  }
  if (!html) return toast('Nothing to print', 'error');
  const helper = document.getElementById('printHelper');
  if (!helper.firstElementChild) clinicPrintReturnFocus = document.activeElement;
  helper.innerHTML = '<div class="clinic-print-shell" role="dialog" aria-modal="true" aria-label="Print preview" tabindex="-1">' + '<div class="clinic-print-toolbar"><strong>Print preview</strong><div class="clinic-print-actions">' + '<button type="button" class="btn btn-secondary" data-preview-close>Close</button>' + '<button type="button" class="btn btn-primary" data-preview-print>Print / Save PDF</button></div></div>' + '<div class="clinic-print-document">' + html + '</div></div>';
  document.body.classList.add('print-preview-open', 'printing-report');
  helper.querySelector('[data-preview-close]').onclick = closeClinicPrintPreview;
  helper.querySelector('[data-preview-print]').onclick = function () {
    try {
      window.print();
    } catch (error) {
      console.error('Print failed:', error);
      toast('Could not open the print dialog.', 'error');
    }
  };
  focusClinicElement(helper.querySelector('.clinic-print-shell'));
}

// ============================================================
// CONSULTATION VIEW / EDIT / DELETE
// ============================================================

async function consultView(id) {
  const doc = await db.collection('consultations').doc(id).get();
  if (!doc.exists) return toast('Consultation not found', 'error');
  const c = doc.data();
  const p = CACHE.patients.find(x => x.id === c.patientId);
  openModal(`
    <div class="flex justify-between items-start mb-3">
      <div>
        <h3 class="text-xl font-bold">Consultation</h3>
        <span class="text-xs text-gray-500">${fmtDate(c.createdAt)} · ${esc(c.doctorName || '')}</span>
      </div>
      <div class="flex gap-2">
        <button onclick="consultEdit('${id}')" class="btn btn-primary text-sm">✏️ Edit</button>
        <button onclick="consultDelete('${id}')" class="btn btn-danger text-sm">🗑 Delete</button>
        <button onclick="closeModal()" class="btn btn-secondary text-sm">Close</button>
      </div>
    </div>

    <div class="card p-3 mb-3 text-sm">
      <div><b>Patient:</b> ${esc(p ? patientName(p) : c.patientName || '—')}</div>
      <div><b>Date:</b> ${esc(c.date || '')}</div>
    </div>

    <table class="mb-3"><tbody>
      <tr><td class="font-medium">Chief Complaint</td><td>${esc(c.complaint || '—')}</td></tr>
      <tr><td class="font-medium">History</td><td>${esc(c.history || '—')}</td></tr>
      <tr><td class="font-medium">Examination</td><td>${esc(c.exam || '—')}</td></tr>
      <tr><td class="font-medium">Investigations</td><td>${esc(c.investigations || '—')}</td></tr>
      <tr><td class="font-medium">Diagnosis</td><td><b>${esc(c.diagnosis || '—')}</b></td></tr>
      <tr><td class="font-medium">Treatment</td><td>${esc(c.treatment || '—')}</td></tr>
      <tr><td class="font-medium">Follow-up</td><td>${esc(c.followUp || '—')}</td></tr>
    </tbody></table>
  `, 'max-w-2xl');
}
async function consultEdit(id) {
  const doc = await db.collection('consultations').doc(id).get();
  if (!doc.exists) return toast('Consultation not found', 'error');
  const c = doc.data();
  const p = CACHE.patients.find(x => x.id === c.patientId);
  openModal(`
    <div class="flex justify-between items-start mb-4">
      <div>
        <h3 class="text-xl font-bold">Edit Consultation</h3>
        <p class="text-xs text-gray-500">Patient: <b>${esc(p ? patientName(p) : '—')}</b></p>
      </div>
      <button onclick="closeModal()" class="btn btn-secondary text-sm">Cancel</button>
    </div>

    <div class="grid grid-cols-1 gap-3">
      <div><label class="label">Chief Complaints</label><textarea id="ce_complaint" class="input" rows="2">${esc(c.complaint || '')}</textarea></div>
      <div><label class="label">History</label><textarea id="ce_history" class="input" rows="2">${esc(c.history || '')}</textarea></div>
      <div><label class="label">Physical Examination</label><textarea id="ce_exam" class="input" rows="2">${esc(c.exam || '')}</textarea></div>
      <div><label class="label">Investigations Planned</label><textarea id="ce_investigations" class="input" rows="2">${esc(c.investigations || '')}</textarea></div>
      <div><label class="label">Diagnosis</label><input id="ce_diagnosis" class="input" value="${esc(c.diagnosis || '')}"></div>
      <div><label class="label">Treatment Plan</label><textarea id="ce_treatment" class="input" rows="2">${esc(c.treatment || '')}</textarea></div>
      <div><label class="label">Follow-up Date</label><input id="ce_followup" type="date" class="input" value="${esc(c.followUp || '')}"></div>
    </div>

    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveConsultEdit('${id}')" class="btn btn-primary">Save Changes</button>
    </div>
  `, 'max-w-3xl');
}
async function saveConsultEdit(id) {
  const diagnosis = document.getElementById('ce_diagnosis').value.trim();
  const doc = await db.collection('consultations').doc(id).get();
  if (!doc.exists) return toast('Consultation not found', 'error');
  const oldData = doc.data();

  // Keep a history of previous versions
  const history = oldData.historyOfEdits || [];
  history.push({
    editedAt: new Date().toISOString(),
    editedBy: CURRENT_USER.name || CURRENT_USER.email,
    previous: {
      complaint: oldData.complaint || '',
      history: oldData.history || '',
      exam: oldData.exam || '',
      investigations: oldData.investigations || '',
      diagnosis: oldData.diagnosis || '',
      treatment: oldData.treatment || '',
      followUp: oldData.followUp || ''
    }
  });
  await db.collection('consultations').doc(id).update({
    complaint: document.getElementById('ce_complaint').value.trim(),
    history: document.getElementById('ce_history').value.trim(),
    exam: document.getElementById('ce_exam').value.trim(),
    investigations: document.getElementById('ce_investigations').value.trim(),
    diagnosis,
    treatment: document.getElementById('ce_treatment').value.trim(),
    followUp: document.getElementById('ce_followup').value,
    historyOfEdits: history,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    updatedBy: CURRENT_USER.name || CURRENT_USER.email
  });
  toast('Consultation updated', 'success');
  closeModal();
  renderView('consultation');
}
async function consultDelete(id) {
  const doc = await db.collection('consultations').doc(id).get();
  if (!doc.exists) return toast('Consultation not found', 'error');
  const c = doc.data();
  const p = CACHE.patients.find(x => x.id === c.patientId);
  const patientLabel = p ? patientName(p) : c.patientName || 'patient';
  if (!confirm(`Permanently delete this consultation?\n\nPatient: ${patientLabel}\nDiagnosis: ${c.diagnosis || '—'}\n\nThis cannot be undone.`)) return;
  await db.collection('consultations').doc(id).delete();
  toast('Consultation deleted', 'success');
  closeModal();
  renderView('consultation');
}
// ============================================================
// LAB RESULT FLAGGING
// ============================================================
function flagLabResult(test, resultValue) {
  if (!resultValue || resultValue === '') return {
    flag: '',
    color: ''
  };
  const val = String(resultValue).trim();

  // 1) Numeric range check (if test has "range" like "4-11" or "4 - 11")
  if (test.range) {
    const m = String(test.range).match(/^\s*(-?\d+\.?\d*)\s*(?:-|–|to)\s*(-?\d+\.?\d*)\s*$/i);
    if (m) {
      const min = parseFloat(m[1]);
      const max = parseFloat(m[2]);
      const num = parseFloat(val);
      if (!isNaN(num)) {
        if (num < min) return {
          flag: 'LOW',
          color: 'bg-red-100 text-red-700'
        };
        if (num > max) return {
          flag: 'HIGH',
          color: 'bg-red-100 text-red-700'
        };
        return {
          flag: 'Normal',
          color: 'bg-green-100 text-green-700'
        };
      }
    }
  }

  // 2) Text normal check (if test has normalText like "Negative")
  if (test.normalText) {
    const normalized = val.toLowerCase();
    const expected = String(test.normalText).toLowerCase().trim();
    if (normalized === expected || normalized.includes(expected)) {
      return {
        flag: 'Normal',
        color: 'bg-green-100 text-green-700'
      };
    }
    return {
      flag: 'Abnormal',
      color: 'bg-red-100 text-red-700'
    };
  }

  // 3) No rule → no flag
  return {
    flag: '',
    color: ''
  };
}
// ============================================================
// SEED STANDARD KENYAN CLINIC LAB CATALOG
// ============================================================
async function seedStandardLabCatalog() {
  if (!confirm('Load ~85 standard lab tests with reference ranges?\n\nExisting tests with the same name will NOT be overwritten.')) return;
  const catalog = [
  // ---- HEMATOLOGY ----
  {
    name: 'Haemoglobin (Hb)',
    category: 'Hematology',
    price: 150,
    unit: 'g/dL',
    range: '12-17'
  }, {
    name: 'WBC',
    category: 'Hematology',
    price: 150,
    unit: 'x10⁹/L',
    range: '4-11'
  }, {
    name: 'Platelets',
    category: 'Hematology',
    price: 150,
    unit: 'x10⁹/L',
    range: '150-450'
  }, {
    name: 'Haematocrit (Hct)',
    category: 'Hematology',
    price: 100,
    unit: '%',
    range: '36-50'
  }, {
    name: 'MCV',
    category: 'Hematology',
    price: 100,
    unit: 'fL',
    range: '80-100'
  }, {
    name: 'MCH',
    category: 'Hematology',
    price: 100,
    unit: 'pg',
    range: '27-33'
  }, {
    name: 'MCHC',
    category: 'Hematology',
    price: 100,
    unit: 'g/dL',
    range: '32-36'
  }, {
    name: 'Lymphocytes',
    category: 'Hematology',
    price: 100,
    unit: '%',
    range: '20-45'
  }, {
    name: 'Neutrophils',
    category: 'Hematology',
    price: 100,
    unit: '%',
    range: '40-75'
  }, {
    name: 'Eosinophils',
    category: 'Hematology',
    price: 100,
    unit: '%',
    range: '0-6'
  }, {
    name: 'Monocytes',
    category: 'Hematology',
    price: 100,
    unit: '%',
    range: '2-10'
  }, {
    name: 'ESR',
    category: 'Hematology',
    price: 150,
    unit: 'mm/hr',
    range: '0-20'
  }, {
    name: 'Blood Group',
    category: 'Hematology',
    price: 200,
    unit: '',
    normalText: ''
  }, {
    name: 'Reticulocyte Count',
    category: 'Hematology',
    price: 300,
    unit: '%',
    range: '0.5-2.5'
  }, {
    name: 'Peripheral Blood Film',
    category: 'Hematology',
    price: 400,
    unit: '',
    normalText: 'Normal'
  },
  // ---- CHEMISTRY ----
  {
    name: 'Random Blood Sugar (RBS)',
    category: 'Chemistry',
    price: 100,
    unit: 'mmol/L',
    range: '3.9-7.8'
  }, {
    name: 'Fasting Blood Sugar (FBS)',
    category: 'Chemistry',
    price: 120,
    unit: 'mmol/L',
    range: '3.9-5.6'
  }, {
    name: 'HbA1c',
    category: 'Chemistry',
    price: 1200,
    unit: '%',
    range: '4-5.7'
  }, {
    name: 'Urea',
    category: 'Chemistry',
    price: 250,
    unit: 'mmol/L',
    range: '2.5-7.1'
  }, {
    name: 'Creatinine',
    category: 'Chemistry',
    price: 250,
    unit: 'µmol/L',
    range: '60-110'
  }, {
    name: 'Sodium (Na+)',
    category: 'Chemistry',
    price: 200,
    unit: 'mmol/L',
    range: '135-145'
  }, {
    name: 'Potassium (K+)',
    category: 'Chemistry',
    price: 200,
    unit: 'mmol/L',
    range: '3.5-5.1'
  }, {
    name: 'Chloride (Cl-)',
    category: 'Chemistry',
    price: 200,
    unit: 'mmol/L',
    range: '98-107'
  }, {
    name: 'Total Calcium',
    category: 'Chemistry',
    price: 250,
    unit: 'mmol/L',
    range: '2.1-2.6'
  }, {
    name: 'Uric Acid',
    category: 'Chemistry',
    price: 300,
    unit: 'µmol/L',
    range: '150-420'
  }, {
    name: 'Total Cholesterol',
    category: 'Chemistry',
    price: 350,
    unit: 'mmol/L',
    range: '0-5.2'
  }, {
    name: 'LDL Cholesterol',
    category: 'Chemistry',
    price: 350,
    unit: 'mmol/L',
    range: '0-3.4'
  }, {
    name: 'HDL Cholesterol',
    category: 'Chemistry',
    price: 350,
    unit: 'mmol/L',
    range: '1.0-2.0'
  }, {
    name: 'Triglycerides',
    category: 'Chemistry',
    price: 350,
    unit: 'mmol/L',
    range: '0-1.7'
  }, {
    name: 'Total Protein',
    category: 'Chemistry',
    price: 250,
    unit: 'g/L',
    range: '64-83'
  }, {
    name: 'Albumin',
    category: 'Chemistry',
    price: 250,
    unit: 'g/L',
    range: '35-50'
  }, {
    name: 'ALT',
    category: 'Chemistry',
    price: 300,
    unit: 'U/L',
    range: '0-40'
  }, {
    name: 'AST',
    category: 'Chemistry',
    price: 300,
    unit: 'U/L',
    range: '0-40'
  }, {
    name: 'ALP',
    category: 'Chemistry',
    price: 300,
    unit: 'U/L',
    range: '30-130'
  }, {
    name: 'GGT',
    category: 'Chemistry',
    price: 350,
    unit: 'U/L',
    range: '0-50'
  }, {
    name: 'Total Bilirubin',
    category: 'Chemistry',
    price: 300,
    unit: 'µmol/L',
    range: '0-20'
  }, {
    name: 'Direct Bilirubin',
    category: 'Chemistry',
    price: 300,
    unit: 'µmol/L',
    range: '0-5'
  }, {
    name: 'Amylase',
    category: 'Chemistry',
    price: 400,
    unit: 'U/L',
    range: '25-125'
  }, {
    name: 'CK-MB',
    category: 'Chemistry',
    price: 900,
    unit: 'ng/mL',
    range: '0-5'
  }, {
    name: 'Troponin I',
    category: 'Chemistry',
    price: 1500,
    unit: 'ng/mL',
    range: '0-0.04'
  },
  // ---- HORMONES ----
  {
    name: 'TSH',
    category: 'Hormones',
    price: 900,
    unit: 'mIU/L',
    range: '0.4-4.0'
  }, {
    name: 'Free T3',
    category: 'Hormones',
    price: 900,
    unit: 'pmol/L',
    range: '3.1-6.8'
  }, {
    name: 'Free T4',
    category: 'Hormones',
    price: 900,
    unit: 'pmol/L',
    range: '12-22'
  }, {
    name: 'Prolactin',
    category: 'Hormones',
    price: 1500,
    unit: 'ng/mL',
    range: '4-23'
  }, {
    name: 'Beta HCG (quantitative)',
    category: 'Hormones',
    price: 1200,
    unit: 'mIU/mL',
    range: '0-5'
  }, {
    name: 'Progesterone',
    category: 'Hormones',
    price: 1500,
    unit: 'ng/mL',
    range: '0-25'
  }, {
    name: 'Testosterone',
    category: 'Hormones',
    price: 1800,
    unit: 'ng/dL',
    range: '300-1000'
  },
  // ---- TUMOR MARKERS ----
  {
    name: 'PSA (Total)',
    category: 'Tumor Markers',
    price: 1500,
    unit: 'ng/mL',
    range: '0-4'
  }, {
    name: 'CEA',
    category: 'Tumor Markers',
    price: 1800,
    unit: 'ng/mL',
    range: '0-3'
  }, {
    name: 'AFP',
    category: 'Tumor Markers',
    price: 1800,
    unit: 'ng/mL',
    range: '0-10'
  }, {
    name: 'CA-125',
    category: 'Tumor Markers',
    price: 2200,
    unit: 'U/mL',
    range: '0-35'
  },
  // ---- MICROBIOLOGY / PARASITOLOGY ----
  {
    name: 'Malaria RDT',
    category: 'Parasitology',
    price: 200,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Malaria Microscopy (BS for MP)',
    category: 'Parasitology',
    price: 300,
    unit: '',
    normalText: 'No parasites seen'
  }, {
    name: 'Stool Ova & Cysts',
    category: 'Parasitology',
    price: 300,
    unit: '',
    normalText: 'No ova or cysts seen'
  }, {
    name: 'Stool Occult Blood',
    category: 'Parasitology',
    price: 300,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Urine Culture & Sensitivity',
    category: 'Microbiology',
    price: 1200,
    unit: '',
    normalText: 'No growth'
  }, {
    name: 'Blood Culture',
    category: 'Microbiology',
    price: 1800,
    unit: '',
    normalText: 'No growth'
  }, {
    name: 'Stool Culture',
    category: 'Microbiology',
    price: 1500,
    unit: '',
    normalText: 'No growth'
  }, {
    name: 'Throat Swab Culture',
    category: 'Microbiology',
    price: 1500,
    unit: '',
    normalText: 'No growth'
  }, {
    name: 'Wound Swab C&S',
    category: 'Microbiology',
    price: 1500,
    unit: '',
    normalText: 'No growth'
  }, {
    name: 'High Vaginal Swab (HVS)',
    category: 'Microbiology',
    price: 800,
    unit: '',
    normalText: 'Normal flora'
  }, {
    name: 'Sputum AFB (Ziehl-Neelsen)',
    category: 'Microbiology',
    price: 500,
    unit: '',
    normalText: 'No AFB seen'
  }, {
    name: 'GeneXpert (TB PCR)',
    category: 'Microbiology',
    price: 3500,
    unit: '',
    normalText: 'MTB not detected'
  }, {
    name: 'Gram Stain',
    category: 'Microbiology',
    price: 500,
    unit: '',
    normalText: 'No organisms seen'
  },
  // ---- SEROLOGY ----
  {
    name: 'HIV Rapid Test',
    category: 'Serology',
    price: 300,
    unit: '',
    normalText: 'Non-reactive'
  }, {
    name: 'Hepatitis B Surface Antigen (HBsAg)',
    category: 'Serology',
    price: 500,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Hepatitis C Antibody',
    category: 'Serology',
    price: 800,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'VDRL / RPR',
    category: 'Serology',
    price: 300,
    unit: '',
    normalText: 'Non-reactive'
  }, {
    name: 'Widal Test',
    category: 'Serology',
    price: 500,
    unit: 'Titre',
    range: '0-80'
  }, {
    name: 'Brucella Agglutination',
    category: 'Serology',
    price: 800,
    unit: 'Titre',
    range: '0-80'
  }, {
    name: 'Rheumatoid Factor (RF)',
    category: 'Serology',
    price: 900,
    unit: 'IU/mL',
    range: '0-20'
  }, {
    name: 'CRP',
    category: 'Serology',
    price: 700,
    unit: 'mg/L',
    range: '0-5'
  }, {
    name: 'Typhoid IgM (Rapid)',
    category: 'Serology',
    price: 600,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Dengue NS1 Antigen',
    category: 'Serology',
    price: 1200,
    unit: '',
    normalText: 'Negative'
  },
  // ---- URINALYSIS ----
  {
    name: 'Urinalysis — Protein',
    category: 'Urinalysis',
    price: 80,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Urinalysis — Glucose',
    category: 'Urinalysis',
    price: 80,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Urinalysis — Ketones',
    category: 'Urinalysis',
    price: 80,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Urinalysis — Blood',
    category: 'Urinalysis',
    price: 80,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Urinalysis — Nitrites',
    category: 'Urinalysis',
    price: 80,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Urinalysis — Leucocytes',
    category: 'Urinalysis',
    price: 80,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Urinalysis — pH',
    category: 'Urinalysis',
    price: 80,
    unit: '',
    range: '4.5-8.0'
  }, {
    name: 'Urinalysis — Specific Gravity',
    category: 'Urinalysis',
    price: 80,
    unit: '',
    range: '1.005-1.030'
  }, {
    name: 'Urinalysis — Pus Cells',
    category: 'Urinalysis',
    price: 80,
    unit: '/hpf',
    range: '0-5'
  }, {
    name: 'Urinalysis — RBC',
    category: 'Urinalysis',
    price: 80,
    unit: '/hpf',
    range: '0-2'
  }, {
    name: 'Urinalysis — Epithelial Cells',
    category: 'Urinalysis',
    price: 80,
    unit: '/hpf',
    range: '0-5'
  },
  // ---- PREGNANCY ----
  {
    name: 'Pregnancy Test (Urine HCG)',
    category: 'Pregnancy',
    price: 200,
    unit: '',
    normalText: 'Negative'
  }, {
    name: 'Pregnancy Test (Blood HCG)',
    category: 'Pregnancy',
    price: 500,
    unit: 'mIU/mL',
    range: '0-5'
  }];

  // Check existing
  const snap = await db.collection('labTests').get();
  const existingNames = new Set(snap.docs.map(d => (d.data().name || '').toLowerCase().trim()));
  let created = 0,
    skipped = 0;
  const batch = db.batch();
  let batchCount = 0;
  for (const t of catalog) {
    const key = t.name.toLowerCase().trim();
    if (existingNames.has(key)) {
      skipped++;
      continue;
    }
    const ref = db.collection('labTests').doc();
    batch.set(ref, {
      name: t.name,
      category: t.category,
      price: t.price || 0,
      unit: t.unit || '',
      range: t.range || '',
      normalText: t.normalText || '',
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    batchCount++;
    created++;
    // Firestore batch limit is 500; flush every 400 just in case
    if (batchCount === 400) {
      await batch.commit();
      batchCount = 0;
    }
  }
  if (batchCount > 0) await batch.commit();
  await loadCache();
  toast(`${created} tests added, ${skipped} skipped (already existed)`, 'success');
  if (typeof manageLabCatalog === 'function') manageLabCatalog();
}
// ============================================================
// SEED STANDARD KENYAN CLINIC DRUG CATALOG
// ============================================================
async function seedStandardDrugCatalog() {
  if (!confirm('Load ~85 common Kenyan clinic drugs?\n\nExisting drugs with the same name will NOT be overwritten.')) return;
  const catalog = [
  // ---- ANALGESICS / ANTIPYRETICS ----
  {
    name: 'Paracetamol',
    form: 'Tablet',
    strength: '500mg',
    price: 10,
    stock: 500,
    reorder: 100
  }, {
    name: 'Paracetamol Syrup',
    form: 'Syrup',
    strength: '120mg/5ml',
    price: 150,
    stock: 40,
    reorder: 10
  }, {
    name: 'Paracetamol Syrup',
    form: 'Syrup',
    strength: '250mg/5ml',
    price: 200,
    stock: 30,
    reorder: 10
  }, {
    name: 'Ibuprofen',
    form: 'Tablet',
    strength: '400mg',
    price: 15,
    stock: 300,
    reorder: 60
  }, {
    name: 'Ibuprofen Syrup',
    form: 'Syrup',
    strength: '100mg/5ml',
    price: 180,
    stock: 25,
    reorder: 8
  }, {
    name: 'Diclofenac',
    form: 'Tablet',
    strength: '50mg',
    price: 15,
    stock: 250,
    reorder: 50
  }, {
    name: 'Diclofenac Gel',
    form: 'Gel',
    strength: '1%',
    price: 350,
    stock: 20,
    reorder: 5
  }, {
    name: 'Aspirin',
    form: 'Tablet',
    strength: '75mg',
    price: 8,
    stock: 200,
    reorder: 40
  }, {
    name: 'Aspirin',
    form: 'Tablet',
    strength: '300mg',
    price: 10,
    stock: 150,
    reorder: 30
  }, {
    name: 'Naproxen',
    form: 'Tablet',
    strength: '250mg',
    price: 25,
    stock: 100,
    reorder: 20
  }, {
    name: 'Tramadol',
    form: 'Capsule',
    strength: '50mg',
    price: 40,
    stock: 80,
    reorder: 20
  }, {
    name: 'Morphine',
    form: 'Injection',
    strength: '10mg/ml',
    price: 150,
    stock: 20,
    reorder: 5
  },
  // ---- ANTIBIOTICS ----
  {
    name: 'Amoxicillin',
    form: 'Capsule',
    strength: '250mg',
    price: 15,
    stock: 300,
    reorder: 60
  }, {
    name: 'Amoxicillin',
    form: 'Capsule',
    strength: '500mg',
    price: 20,
    stock: 200,
    reorder: 40
  }, {
    name: 'Amoxicillin Syrup',
    form: 'Syrup',
    strength: '125mg/5ml',
    price: 180,
    stock: 30,
    reorder: 8
  }, {
    name: 'Amoxicillin Syrup',
    form: 'Syrup',
    strength: '250mg/5ml',
    price: 250,
    stock: 25,
    reorder: 8
  }, {
    name: 'Amoxicillin-Clavulanate',
    form: 'Tablet',
    strength: '500mg/125mg',
    price: 60,
    stock: 100,
    reorder: 20
  }, {
    name: 'Amoxicillin-Clavulanate Syrup',
    form: 'Syrup',
    strength: '228mg/5ml',
    price: 450,
    stock: 20,
    reorder: 5
  }, {
    name: 'Ampicillin',
    form: 'Capsule',
    strength: '500mg',
    price: 20,
    stock: 150,
    reorder: 30
  }, {
    name: 'Azithromycin',
    form: 'Tablet',
    strength: '250mg',
    price: 100,
    stock: 100,
    reorder: 20
  }, {
    name: 'Azithromycin',
    form: 'Tablet',
    strength: '500mg',
    price: 180,
    stock: 80,
    reorder: 15
  }, {
    name: 'Azithromycin Syrup',
    form: 'Syrup',
    strength: '200mg/5ml',
    price: 500,
    stock: 15,
    reorder: 4
  }, {
    name: 'Cefixime',
    form: 'Tablet',
    strength: '200mg',
    price: 80,
    stock: 100,
    reorder: 20
  }, {
    name: 'Ceftriaxone',
    form: 'Injection',
    strength: '1g',
    price: 250,
    stock: 50,
    reorder: 10
  }, {
    name: 'Ciprofloxacin',
    form: 'Tablet',
    strength: '500mg',
    price: 30,
    stock: 200,
    reorder: 40
  }, {
    name: 'Ciprofloxacin',
    form: 'Infusion',
    strength: '200mg/100ml',
    price: 350,
    stock: 20,
    reorder: 5
  }, {
    name: 'Clarithromycin',
    form: 'Tablet',
    strength: '500mg',
    price: 120,
    stock: 60,
    reorder: 15
  }, {
    name: 'Cloxacillin',
    form: 'Capsule',
    strength: '500mg',
    price: 25,
    stock: 150,
    reorder: 30
  }, {
    name: 'Cotrimoxazole',
    form: 'Tablet',
    strength: '480mg',
    price: 10,
    stock: 400,
    reorder: 80
  }, {
    name: 'Cotrimoxazole Syrup',
    form: 'Syrup',
    strength: '240mg/5ml',
    price: 150,
    stock: 40,
    reorder: 10
  }, {
    name: 'Doxycycline',
    form: 'Capsule',
    strength: '100mg',
    price: 15,
    stock: 250,
    reorder: 50
  }, {
    name: 'Erythromycin',
    form: 'Tablet',
    strength: '500mg',
    price: 30,
    stock: 150,
    reorder: 30
  }, {
    name: 'Gentamicin',
    form: 'Injection',
    strength: '40mg/ml',
    price: 60,
    stock: 40,
    reorder: 10
  }, {
    name: 'Metronidazole',
    form: 'Tablet',
    strength: '200mg',
    price: 10,
    stock: 300,
    reorder: 60
  }, {
    name: 'Metronidazole',
    form: 'Tablet',
    strength: '400mg',
    price: 18,
    stock: 250,
    reorder: 50
  }, {
    name: 'Metronidazole Syrup',
    form: 'Syrup',
    strength: '200mg/5ml',
    price: 200,
    stock: 25,
    reorder: 8
  }, {
    name: 'Metronidazole Infusion',
    form: 'Infusion',
    strength: '500mg/100ml',
    price: 300,
    stock: 15,
    reorder: 5
  }, {
    name: 'Nitrofurantoin',
    form: 'Capsule',
    strength: '100mg',
    price: 40,
    stock: 100,
    reorder: 20
  }, {
    name: 'Norfloxacin',
    form: 'Tablet',
    strength: '400mg',
    price: 30,
    stock: 150,
    reorder: 30
  }, {
    name: 'Penicillin V',
    form: 'Tablet',
    strength: '250mg',
    price: 15,
    stock: 200,
    reorder: 40
  },
  // ---- ANTI-MALARIALS ----
  {
    name: 'Artemether/Lumefantrine',
    form: 'Tablet',
    strength: '20/120mg',
    price: 30,
    stock: 400,
    reorder: 80
  }, {
    name: 'Artemether/Lumefantrine (Pediatric)',
    form: 'Tablet',
    strength: '20/120mg (6-pack)',
    price: 25,
    stock: 150,
    reorder: 30
  }, {
    name: 'Artemether Injection',
    form: 'Injection',
    strength: '80mg/ml',
    price: 350,
    stock: 30,
    reorder: 8
  }, {
    name: 'Artesunate',
    form: 'Injection',
    strength: '60mg',
    price: 400,
    stock: 25,
    reorder: 8
  }, {
    name: 'Quinine',
    form: 'Tablet',
    strength: '300mg',
    price: 30,
    stock: 150,
    reorder: 30
  }, {
    name: 'Quinine Syrup',
    form: 'Syrup',
    strength: '100mg/5ml',
    price: 250,
    stock: 20,
    reorder: 5
  }, {
    name: 'Sulfadoxine/Pyrimethamine',
    form: 'Tablet',
    strength: '500/25mg',
    price: 50,
    stock: 100,
    reorder: 20
  },
  // ---- ANTIPARASITICS ----
  {
    name: 'Albendazole',
    form: 'Tablet',
    strength: '400mg',
    price: 30,
    stock: 150,
    reorder: 30
  }, {
    name: 'Albendazole Syrup',
    form: 'Syrup',
    strength: '200mg/5ml',
    price: 250,
    stock: 25,
    reorder: 8
  }, {
    name: 'Mebendazole',
    form: 'Tablet',
    strength: '100mg',
    price: 20,
    stock: 150,
    reorder: 30
  }, {
    name: 'Praziquantel',
    form: 'Tablet',
    strength: '600mg',
    price: 60,
    stock: 80,
    reorder: 20
  }, {
    name: 'Ivermectin',
    form: 'Tablet',
    strength: '3mg',
    price: 40,
    stock: 60,
    reorder: 15
  },
  // ---- CARDIOVASCULAR ----
  {
    name: 'Amlodipine',
    form: 'Tablet',
    strength: '5mg',
    price: 15,
    stock: 300,
    reorder: 60
  }, {
    name: 'Amlodipine',
    form: 'Tablet',
    strength: '10mg',
    price: 20,
    stock: 200,
    reorder: 40
  }, {
    name: 'Atenolol',
    form: 'Tablet',
    strength: '50mg',
    price: 15,
    stock: 200,
    reorder: 40
  }, {
    name: 'Atenolol',
    form: 'Tablet',
    strength: '100mg',
    price: 20,
    stock: 150,
    reorder: 30
  }, {
    name: 'Enalapril',
    form: 'Tablet',
    strength: '5mg',
    price: 20,
    stock: 150,
    reorder: 30
  }, {
    name: 'Enalapril',
    form: 'Tablet',
    strength: '10mg',
    price: 25,
    stock: 120,
    reorder: 25
  }, {
    name: 'Losartan',
    form: 'Tablet',
    strength: '50mg',
    price: 30,
    stock: 150,
    reorder: 30
  }, {
    name: 'Captopril',
    form: 'Tablet',
    strength: '25mg',
    price: 15,
    stock: 150,
    reorder: 30
  }, {
    name: 'Hydrochlorothiazide',
    form: 'Tablet',
    strength: '25mg',
    price: 12,
    stock: 200,
    reorder: 40
  }, {
    name: 'Nifedipine',
    form: 'Tablet',
    strength: '20mg (SR)',
    price: 25,
    stock: 150,
    reorder: 30
  }, {
    name: 'Simvastatin',
    form: 'Tablet',
    strength: '20mg',
    price: 25,
    stock: 150,
    reorder: 30
  }, {
    name: 'Atorvastatin',
    form: 'Tablet',
    strength: '20mg',
    price: 40,
    stock: 120,
    reorder: 25
  }, {
    name: 'Aspirin',
    form: 'Tablet',
    strength: '75mg (cardio)',
    price: 8,
    stock: 300,
    reorder: 60
  }, {
    name: 'Furosemide',
    form: 'Tablet',
    strength: '40mg',
    price: 12,
    stock: 200,
    reorder: 40
  }, {
    name: 'Furosemide Injection',
    form: 'Injection',
    strength: '20mg/2ml',
    price: 60,
    stock: 40,
    reorder: 10
  }, {
    name: 'Spironolactone',
    form: 'Tablet',
    strength: '25mg',
    price: 25,
    stock: 100,
    reorder: 20
  }, {
    name: 'Digoxin',
    form: 'Tablet',
    strength: '0.25mg',
    price: 15,
    stock: 100,
    reorder: 20
  }, {
    name: 'Warfarin',
    form: 'Tablet',
    strength: '5mg',
    price: 20,
    stock: 80,
    reorder: 20
  }, {
    name: 'Clopidogrel',
    form: 'Tablet',
    strength: '75mg',
    price: 35,
    stock: 100,
    reorder: 20
  },
  // ---- DIABETES ----
  {
    name: 'Metformin',
    form: 'Tablet',
    strength: '500mg',
    price: 10,
    stock: 400,
    reorder: 80
  }, {
    name: 'Metformin',
    form: 'Tablet',
    strength: '850mg',
    price: 15,
    stock: 250,
    reorder: 50
  }, {
    name: 'Glibenclamide',
    form: 'Tablet',
    strength: '5mg',
    price: 12,
    stock: 200,
    reorder: 40
  }, {
    name: 'Gliclazide',
    form: 'Tablet',
    strength: '80mg',
    price: 20,
    stock: 150,
    reorder: 30
  }, {
    name: 'Insulin (Mixtard)',
    form: 'Injection',
    strength: '100IU/ml 10ml',
    price: 1200,
    stock: 15,
    reorder: 5
  }, {
    name: 'Insulin (Actrapid)',
    form: 'Injection',
    strength: '100IU/ml 10ml',
    price: 1100,
    stock: 12,
    reorder: 4
  },
  // ---- RESPIRATORY ----
  {
    name: 'Salbutamol Inhaler',
    form: 'Inhaler',
    strength: '100mcg/dose',
    price: 500,
    stock: 40,
    reorder: 10
  }, {
    name: 'Salbutamol Syrup',
    form: 'Syrup',
    strength: '2mg/5ml',
    price: 200,
    stock: 30,
    reorder: 10
  }, {
    name: 'Salbutamol Nebules',
    form: 'Nebule',
    strength: '2.5mg/2.5ml',
    price: 60,
    stock: 50,
    reorder: 15
  }, {
    name: 'Beclomethasone Inhaler',
    form: 'Inhaler',
    strength: '250mcg/dose',
    price: 900,
    stock: 15,
    reorder: 5
  }, {
    name: 'Prednisolone',
    form: 'Tablet',
    strength: '5mg',
    price: 8,
    stock: 300,
    reorder: 60
  }, {
    name: 'Prednisolone',
    form: 'Tablet',
    strength: '20mg',
    price: 15,
    stock: 150,
    reorder: 30
  }, {
    name: 'Hydrocortisone Injection',
    form: 'Injection',
    strength: '100mg',
    price: 120,
    stock: 30,
    reorder: 8
  }, {
    name: 'Dexamethasone Injection',
    form: 'Injection',
    strength: '4mg/ml',
    price: 60,
    stock: 40,
    reorder: 10
  }, {
    name: 'Cetirizine',
    form: 'Tablet',
    strength: '10mg',
    price: 12,
    stock: 300,
    reorder: 60
  }, {
    name: 'Loratadine',
    form: 'Tablet',
    strength: '10mg',
    price: 15,
    stock: 200,
    reorder: 40
  }, {
    name: 'Chlorpheniramine',
    form: 'Tablet',
    strength: '4mg',
    price: 8,
    stock: 200,
    reorder: 40
  }, {
    name: 'Promethazine Syrup',
    form: 'Syrup',
    strength: '5mg/5ml',
    price: 200,
    stock: 25,
    reorder: 8
  },
  // ---- GASTROINTESTINAL ----
  {
    name: 'Omeprazole',
    form: 'Capsule',
    strength: '20mg',
    price: 20,
    stock: 250,
    reorder: 50
  }, {
    name: 'Omeprazole',
    form: 'Capsule',
    strength: '40mg',
    price: 30,
    stock: 150,
    reorder: 30
  }, {
    name: 'Ranitidine',
    form: 'Tablet',
    strength: '150mg',
    price: 15,
    stock: 200,
    reorder: 40
  }, {
    name: 'ORS Sachet',
    form: 'Sachet',
    strength: 'Low osmolarity',
    price: 30,
    stock: 300,
    reorder: 60
  }, {
    name: 'Zinc Sulphate',
    form: 'Tablet',
    strength: '20mg',
    price: 10,
    stock: 200,
    reorder: 40
  }, {
    name: 'Metoclopramide',
    form: 'Tablet',
    strength: '10mg',
    price: 10,
    stock: 150,
    reorder: 30
  }, {
    name: 'Buscopan',
    form: 'Tablet',
    strength: '10mg',
    price: 25,
    stock: 100,
    reorder: 20
  }, {
    name: 'Buscopan Injection',
    form: 'Injection',
    strength: '20mg/ml',
    price: 80,
    stock: 30,
    reorder: 8
  },
  // ---- ANTIFUNGALS / ANTIVIRALS ----
  {
    name: 'Fluconazole',
    form: 'Capsule',
    strength: '150mg',
    price: 60,
    stock: 100,
    reorder: 20
  }, {
    name: 'Fluconazole',
    form: 'Capsule',
    strength: '200mg',
    price: 80,
    stock: 80,
    reorder: 15
  }, {
    name: 'Clotrimazole Pessaries',
    form: 'Pessary',
    strength: '500mg',
    price: 200,
    stock: 30,
    reorder: 8
  }, {
    name: 'Clotrimazole Cream',
    form: 'Cream',
    strength: '1% 20g',
    price: 150,
    stock: 40,
    reorder: 10
  }, {
    name: 'Ketoconazole Cream',
    form: 'Cream',
    strength: '2% 15g',
    price: 250,
    stock: 25,
    reorder: 8
  }, {
    name: 'Griseofulvin',
    form: 'Tablet',
    strength: '250mg',
    price: 30,
    stock: 80,
    reorder: 20
  }, {
    name: 'Acyclovir',
    form: 'Tablet',
    strength: '400mg',
    price: 50,
    stock: 60,
    reorder: 15
  }, {
    name: 'Acyclovir Cream',
    form: 'Cream',
    strength: '5% 5g',
    price: 300,
    stock: 20,
    reorder: 5
  },
  // ---- VITAMINS / SUPPLEMENTS ----
  {
    name: 'Ferrous Sulphate',
    form: 'Tablet',
    strength: '200mg',
    price: 8,
    stock: 400,
    reorder: 80
  }, {
    name: 'Folic Acid',
    form: 'Tablet',
    strength: '5mg',
    price: 8,
    stock: 300,
    reorder: 60
  }, {
    name: 'Vitamin C',
    form: 'Tablet',
    strength: '100mg',
    price: 5,
    stock: 400,
    reorder: 80
  }, {
    name: 'Multivitamin',
    form: 'Tablet',
    strength: 'Adult',
    price: 15,
    stock: 200,
    reorder: 40
  }, {
    name: 'Vitamin B Complex',
    form: 'Tablet',
    strength: 'Standard',
    price: 12,
    stock: 200,
    reorder: 40
  }, {
    name: 'Calcium + Vitamin D',
    form: 'Tablet',
    strength: '500mg/400IU',
    price: 25,
    stock: 150,
    reorder: 30
  },
  // ---- INJECTABLES / EMERGENCY ----
  {
    name: 'Adrenaline',
    form: 'Injection',
    strength: '1mg/ml',
    price: 100,
    stock: 20,
    reorder: 5
  }, {
    name: 'Atropine',
    form: 'Injection',
    strength: '0.6mg/ml',
    price: 80,
    stock: 20,
    reorder: 5
  }, {
    name: 'Diazepam',
    form: 'Injection',
    strength: '5mg/ml',
    price: 100,
    stock: 15,
    reorder: 4
  }, {
    name: 'Normal Saline',
    form: 'Infusion',
    strength: '0.9% 500ml',
    price: 100,
    stock: 100,
    reorder: 30
  }, {
    name: 'Ringer\'s Lactate',
    form: 'Infusion',
    strength: '500ml',
    price: 120,
    stock: 80,
    reorder: 20
  }, {
    name: 'Dextrose 5%',
    form: 'Infusion',
    strength: '500ml',
    price: 100,
    stock: 80,
    reorder: 20
  }, {
    name: 'Dextrose 50%',
    form: 'Injection',
    strength: '50ml',
    price: 150,
    stock: 20,
    reorder: 5
  }, {
    name: 'Hydralazine',
    form: 'Injection',
    strength: '20mg/ml',
    price: 150,
    stock: 15,
    reorder: 4
  }, {
    name: 'Magnesium Sulphate',
    form: 'Injection',
    strength: '50% 10ml',
    price: 100,
    stock: 25,
    reorder: 6
  },
  // ---- OPHTHALMIC / TOPICAL ----
  {
    name: 'Chloramphenicol Eye Drops',
    form: 'Drops',
    strength: '0.5%',
    price: 100,
    stock: 40,
    reorder: 10
  }, {
    name: 'Gentamicin Eye Drops',
    form: 'Drops',
    strength: '0.3%',
    price: 120,
    stock: 30,
    reorder: 8
  }, {
    name: 'Tetracycline Eye Ointment',
    form: 'Ointment',
    strength: '1%',
    price: 80,
    stock: 40,
    reorder: 10
  }, {
    name: 'Hydrocortisone Cream',
    form: 'Cream',
    strength: '1% 15g',
    price: 150,
    stock: 30,
    reorder: 8
  }, {
    name: 'Gentian Violet',
    form: 'Solution',
    strength: '1%',
    price: 80,
    stock: 25,
    reorder: 6
  }, {
    name: 'Povidone Iodine',
    form: 'Solution',
    strength: '10%',
    price: 120,
    stock: 30,
    reorder: 8
  }, {
    name: 'Hydrogen Peroxide',
    form: 'Solution',
    strength: '6%',
    price: 80,
    stock: 25,
    reorder: 6
  }];

  // Check existing drugs
  const snap = await db.collection('drugs').get();
  const existing = new Set(snap.docs.map(d => {
    const x = d.data();
    return `${(x.name || '').toLowerCase().trim()}|${(x.strength || '').toLowerCase().trim()}`;
  }));
  let created = 0,
    skipped = 0;
  const batch = db.batch();
  let batchCount = 0;
  for (const d of catalog) {
    const key = `${d.name.toLowerCase().trim()}|${(d.strength || '').toLowerCase().trim()}`;
    if (existing.has(key)) {
      skipped++;
      continue;
    }
    const ref = db.collection('drugs').doc();
    batch.set(ref, {
      name: d.name,
      form: d.form,
      strength: d.strength,
      price: d.price,
      stock: d.stock,
      reorder: d.reorder,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    batchCount++;
    created++;
    if (batchCount === 400) {
      await batch.commit();
      batchCount = 0;
    }
  }
  if (batchCount > 0) await batch.commit();
  await loadCache();
  toast(`${created} drugs added, ${skipped} skipped`, 'success');
  if (typeof manageDrugCatalog === 'function') manageDrugCatalog();
}
// ============================================================
// LABORATORY MODULE
// ============================================================
async function viewLab(c) {
  const [ordersSnap, catalogSnap] = await Promise.all([db.collection('labOrders').orderBy('createdAt', 'desc').limit(100).get(), db.collection('labTests').orderBy('name').get()]);
  const orders = ordersSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  CACHE.labTests = catalogSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  const pending = orders.filter(o => o.status === 'pending');
  const completed = orders.filter(o => o.status === 'ready');
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4">
      <h2 class="text-2xl font-bold">Laboratory</h2>
      <div class="flex gap-2">
        <button onclick="labNewOrderModal()" class="btn btn-primary">+ New Lab Order</button>
        <button onclick="manageLabCatalog()" class="btn btn-secondary">⚙ Catalog</button>
      </div>
    </div>

    <div id="labAppointmentReminders"></div>
    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Pending (${pending.length})</h3>
      ${pending.length ? `<table><thead><tr><th>Date</th><th>Patient</th><th>Tests</th><th>Status</th><th></th></tr></thead><tbody>
        ${pending.map(o => {
    const p = CACHE.patients.find(x => x.id === o.patientId);
    return `<tr>
            <td>${fmtDate(o.createdAt)}</td>
            <td>${esc(p ? patientName(p) : '—')}</td>
            <td>${esc((o.tests || []).map(t => t.name).join(', '))}</td>
            <td><span class="badge bg-yellow-100 text-yellow-700">pending</span></td>
            <td><button onclick="labResultModal('${o.id}')" class="text-blue-600 text-sm">Enter Results</button></td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No pending lab orders.</p>'}
    </div>

    <div class="card p-4">
      <h3 class="font-semibold mb-2">Completed (last 100)</h3>
      ${completed.length ? `<table><thead><tr><th>Date</th><th>Patient</th><th>Tests</th><th></th></tr></thead><tbody>
        ${completed.map(o => {
    const p = CACHE.patients.find(x => x.id === o.patientId);
    return `<tr>
            <td>${fmtDate(o.completedAt || o.createdAt)}</td>
            <td>${esc(p ? patientName(p) : '—')}</td>
            <td>${esc((o.tests || []).map(t => t.name).join(', '))}</td>
            <td><button onclick="labResultView('${o.id}')" class="text-blue-600 text-sm">View</button></td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No completed orders.</p>'}
    </div>`;
  renderAppointmentReminders(c.querySelector('#labAppointmentReminders'));
}
function labSelectPatient(pid) {
  labNewOrderModal(pid);
}
function labNewOrderModal(pid) {
  const tests = CACHE.labTests;
  const groups = {};
  tests.forEach(t => {
    const cat = (t.category || 'Uncategorized').trim() || 'Uncategorized';
    if (!groups[cat]) groups[cat] = [];
    groups[cat].push(t);
  });
  const categories = Object.keys(groups).sort();
  openModal(`
    <h3 class="text-xl font-bold mb-4">New Lab Order</h3>
    <div class="mb-3">
      <label class="label">Patient *</label>
      <input id="lo_patient" class="input" placeholder="Type name…" ${pid ? 'disabled' : ''}>
      <div id="lo_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>
    <div class="mb-3">
      <label class="label">Select Tests</label>
      ${tests.length ? `
        <div class="border rounded max-h-96 overflow-y-auto">
          ${categories.map(cat => `
            <div class="border-b last:border-b-0">
              <div class="bg-gray-100 px-3 py-2 font-semibold text-sm flex items-center justify-between">
                <span>${esc(cat)}</span>
                <button type="button" class="text-xs text-blue-600" onclick="toggleCategory('${esc(cat).replace(/'/g, "\\'")}', true)">select all</button>
              </div>
              <div class="p-2 grid grid-cols-2 gap-2">
                ${groups[cat].map(t => `
                  <label class="flex items-center gap-2 text-sm">
                    <input type="checkbox" class="lab-test-cb" value="${t.id}" data-name="${esc(t.name)}" data-price="${t.price || 0}" data-cat="${esc(cat)}">
                    <span>${esc(t.name)} <span class="text-gray-400">${t.price ? '· KES ' + t.price : ''}</span></span>
                  </label>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      ` : '<p class="text-gray-400">No tests in catalog. Add them in ⚙ Catalog.</p>'}
    </div>
    <div class="mb-3"><label class="label">Clinical Notes</label><textarea id="lo_notes" class="input" rows="2"></textarea></div>
    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveLabOrder()" class="btn btn-primary">Create Order</button>
    </div>
  `, 'max-w-2xl');
  patientPicker('lo_patient', () => {});
  if (pid) {
    const p = CACHE.patients.find(x => x.id === pid);
    if (p) {
      const inp = document.getElementById('lo_patient');
      inp.value = patientName(p);
      inp.dataset.patientId = pid;
    }
  }
}
function toggleCategory(cat, state) {
  document.querySelectorAll(`.lab-test-cb[data-cat="${cat}"]`).forEach(cb => {
    cb.checked = state;
  });
}
async function saveLabOrder() {
  const inp = document.getElementById('lo_patient');
  const patientId = inp.dataset.patientId;
  if (!patientId) return toast('Select patient', 'error');
  const checked = [...document.querySelectorAll('.lab-test-cb:checked')];
  if (!checked.length) return toast('Select at least one test', 'error');
  const tests = checked.map(cb => ({
    id: cb.value,
    name: cb.dataset.name,
    price: parseFloat(cb.dataset.price) || 0
  }));
  const visit = await getOrCreateTodayVisit(patientId);
  await db.collection('labOrders').add({
    patientId,
    visitId: visit.id,
    date: todayStr(),
    tests,
    notes: document.getElementById('lo_notes').value.trim(),
    status: 'pending',
    orderedBy: CURRENT_USER.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast('Lab order created', 'success');
  closeModal();
  renderView('lab');
}
async function labResultModal(orderId) {
  const doc = await db.collection('labOrders').doc(orderId).get();
  const o = doc.data();
  const p = CACHE.patients.find(x => x.id === o.patientId);
  openModal(`
    <h3 class="text-xl font-bold mb-4">Enter Lab Results</h3>
    <p class="text-sm text-gray-600 mb-3">Patient: <b>${esc(p ? patientName(p) : '—')}</b></p>
    <div class="space-y-2 mb-3">
      ${(o.tests || []).map((t, i) => {
    const cat = (CACHE.labTests || []).find(x => x.id === t.id);
    const hint = cat ? [cat.unit ? `Unit: ${cat.unit}` : '', cat.range ? `Normal: ${cat.range}` : '', cat.normalText ? `Expected: ${cat.normalText}` : ''].filter(Boolean).join(' · ') : '';
    return `<div class="border rounded p-2">
          <label class="label">${esc(t.name)}</label>
          ${hint ? `<div class="text-xs text-gray-500 mb-1">${esc(hint)}</div>` : ''}
          <input class="input result-input" data-i="${i}" value="${esc(t.result || '')}" placeholder="Result / value">
        </div>`;
  }).join('')}
    </div>
    <div class="mb-3"><label class="label">Lab Notes</label><textarea id="lr_notes" class="input" rows="2">${esc(o.labNotes || '')}</textarea></div>
    <div class="flex justify-end gap-2">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveLabResults('${orderId}')" class="btn btn-primary">Save & Mark Ready</button>
    </div>
  `);
}
async function saveLabResults(orderId) {
  const doc = await db.collection('labOrders').doc(orderId).get();
  const o = doc.data();
  const inputs = [...document.querySelectorAll('.result-input')];
  const tests = o.tests.map((t, i) => {
    const result = inputs[i].value.trim();
    // Look up the catalog test to get its range/normalText
    const cat = (CACHE.labTests || []).find(x => x.id === t.id);
    const flagInfo = cat ? flagLabResult(cat, result) : {
      flag: '',
      color: ''
    };
    return {
      ...t,
      result,
      flag: flagInfo.flag,
      unit: (cat === null || cat === void 0 ? void 0 : cat.unit) || t.unit || '',
      range: (cat === null || cat === void 0 ? void 0 : cat.range) || t.range || '',
      normalText: (cat === null || cat === void 0 ? void 0 : cat.normalText) || t.normalText || ''
    };
  });
  await db.collection('labOrders').doc(orderId).update({
    tests,
    labNotes: document.getElementById('lr_notes').value.trim(),
    status: 'ready',
    completedAt: firebase.firestore.FieldValue.serverTimestamp(),
    completedBy: CURRENT_USER.uid
  });
  toast('Results saved', 'success');
  closeModal();
  renderView('lab');
}
async function labResultView(orderId) {
  const doc = await db.collection('labOrders').doc(orderId).get();
  const o = doc.data();
  const p = CACHE.patients.find(x => x.id === o.patientId);
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Lab Report</h3>
      <div><button onclick="printElement('#printArea')" class="btn btn-secondary text-sm">🖨 Print</button>
      <button onclick="closeModal()" class="btn btn-secondary text-sm">Close</button></div>
    </div>
    <div id="printArea">
      <div class="text-center mb-4">
       <img src="logo.png" alt="Logo" style="max-width:280px;max-height:140px;margin:0 auto .6rem auto;display:block">
        <h2 class="text-2xl font-bold">StraightUpMedical</h2>
        <p class="text-sm text-gray-500">Laboratory Report</p>
      </div>
      <table class="mb-3"><tbody>
        <tr><td><b>Patient:</b></td><td>${esc(p ? patientName(p) : '—')}</td>
            <td><b>Number:</b></td><td>${esc((p === null || p === void 0 ? void 0 : p.number) || '')}</td></tr>
        <tr><td><b>Date:</b></td><td>${fmtDate(o.completedAt || o.createdAt)}</td>
            <td><b>Order:</b></td><td>${orderId.slice(0, 8)}</td></tr>
      </tbody></table>
      <table>
        <thead><tr><th>Test</th><th>Result</th><th>Unit</th><th>Reference</th><th>Flag</th></tr></thead>
        <tbody>${(o.tests || []).map(t => {
    const ref = t.range || t.normalText || '—';
    const flagBadge = t.flag ? `<span class="badge ${t.flag === 'Normal' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}">${esc(t.flag)}</span>` : '—';
    return `<tr>
            <td>${esc(t.name)}</td>
            <td><b>${esc(t.result || '—')}</b></td>
            <td>${esc(t.unit || '—')}</td>
            <td>${esc(ref)}</td>
            <td>${flagBadge}</td>
          </tr>`;
  }).join('')}</tbody>
      </table>
      ${o.labNotes ? `<p class="mt-3 text-sm"><b>Notes:</b> ${esc(o.labNotes)}</p>` : ''}
      <p class="mt-4 text-xs text-gray-500">Reviewed by: ______________________   Date: ____________</p>
    </div>
  `, 'max-w-3xl');
}
async function manageLabCatalog() {
  const snap = await db.collection('labTests').orderBy('name').get();
  const items = snap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Lab Test Catalog</h3>
      <button onclick="closeModal()" class="btn btn-secondary">Close</button>
    </div>

    <div class="bg-blue-50 border border-blue-200 p-2 rounded mb-3 text-xs">
      <b>Range</b> → enter as <code>min-max</code> (e.g. <code>4-11</code>) for numeric tests. Leave blank for text.
      <br><b>Normal text</b> → for tests with text results (e.g. "Negative", "Not detected"). Leave blank for numeric.
    </div>

    <div class="grid grid-cols-12 gap-2 mb-3">
      <input id="lc_name" class="input col-span-3" placeholder="Test name">
      <input id="lc_category" class="input col-span-2" placeholder="Category">
      <input id="lc_price" type="number" class="input col-span-1" placeholder="KES">
      <input id="lc_unit" class="input col-span-2" placeholder="Unit">
      <input id="lc_range" class="input col-span-2" placeholder="Range (4-11)">
      <input id="lc_normal" class="input col-span-1" placeholder="Normal">
      <button onclick="addLabTest()" class="btn btn-primary col-span-1">Add</button>
    </div>
   

    <div class="max-h-96 overflow-y-auto">
    <table><thead><tr>
      <th>Name</th><th>Category</th><th>Price</th><th>Unit</th><th>Range</th><th>Normal</th><th></th>
    </tr></thead><tbody>
      ${items.map(t => `<tr id="lc_row_${t.id}">
        <td><input class="input lc-edit-name" value="${esc(t.name)}" style="display:none"><span class="lc-view-name">${esc(t.name)}</span></td>
        <td><input class="input lc-edit-cat" value="${esc(t.category || '')}" style="display:none"><span class="lc-view-cat">${esc(t.category || '')}</span></td>
        <td><input type="number" class="input lc-edit-price" value="${t.price || 0}" style="display:none"><span class="lc-view-price">${t.price || 0}</span></td>
        <td><input class="input lc-edit-unit" value="${esc(t.unit || '')}" style="display:none"><span class="lc-view-unit">${esc(t.unit || '')}</span></td>
        <td><input class="input lc-edit-range" value="${esc(t.range || '')}" style="display:none"><span class="lc-view-range">${esc(t.range || '')}</span></td>
        <td><input class="input lc-edit-normal" value="${esc(t.normalText || '')}" style="display:none"><span class="lc-view-normal">${esc(t.normalText || '')}</span></td>
        <td class="whitespace-nowrap">
          <button class="lc-edit-btn text-blue-600 text-sm" onclick="editLabRow('${t.id}')">Edit</button>
          <button class="lc-save-btn text-green-600 text-sm hidden" onclick="saveLabRow('${t.id}')">Save</button>
          <button class="lc-cancel-btn text-gray-500 text-sm hidden" onclick="cancelLabRow('${t.id}')">Cancel</button>
          <button class="lc-del-btn text-red-600 text-sm ml-2" onclick="delLabTest('${t.id}')">Delete</button>
        </td>
      </tr>`).join('')}
    </tbody></table>
    </div>
  `, 'max-w-5xl');
}
function editLabRow(id) {
  const row = document.getElementById('lc_row_' + id);
  row.querySelectorAll('input').forEach(i => i.style.display = '');
  row.querySelectorAll('span[class^="lc-view-"]').forEach(s => s.style.display = 'none');
  row.querySelector('.lc-edit-btn').classList.add('hidden');
  row.querySelector('.lc-del-btn').classList.add('hidden');
  row.querySelector('.lc-save-btn').classList.remove('hidden');
  row.querySelector('.lc-cancel-btn').classList.remove('hidden');
}
function cancelLabRow(id) {
  const row = document.getElementById('lc_row_' + id);
  row.querySelectorAll('input').forEach(i => i.style.display = 'none');
  row.querySelectorAll('span[class^="lc-view-"]').forEach(s => s.style.display = '');
  row.querySelector('.lc-edit-btn').classList.remove('hidden');
  row.querySelector('.lc-del-btn').classList.remove('hidden');
  row.querySelector('.lc-save-btn').classList.add('hidden');
  row.querySelector('.lc-cancel-btn').classList.add('hidden');
}
async function saveLabRow(id) {
  const row = document.getElementById('lc_row_' + id);
  const name = row.querySelector('.lc-edit-name').value.trim();
  if (!name) return toast('Name required', 'error');
  const data = {
    name,
    category: row.querySelector('.lc-edit-cat').value.trim(),
    price: parseFloat(row.querySelector('.lc-edit-price').value) || 0,
    unit: row.querySelector('.lc-edit-unit').value.trim(),
    range: row.querySelector('.lc-edit-range').value.trim(),
    normalText: row.querySelector('.lc-edit-normal').value.trim()
  };
  await db.collection('labTests').doc(id).update(data);
  toast('Updated', 'success');
  row.querySelector('.lc-view-name').textContent = data.name;
  row.querySelector('.lc-view-cat').textContent = data.category;
  row.querySelector('.lc-view-price').textContent = data.price;
  row.querySelector('.lc-view-unit').textContent = data.unit;
  row.querySelector('.lc-view-range').textContent = data.range;
  row.querySelector('.lc-view-normal').textContent = data.normalText;
  cancelLabRow(id);
}
async function addLabTest() {
  const name = document.getElementById('lc_name').value.trim();
  if (!name) return toast('Name required', 'error');
  await db.collection('labTests').add({
    name,
    category: document.getElementById('lc_category').value.trim(),
    price: parseFloat(document.getElementById('lc_price').value) || 0,
    unit: document.getElementById('lc_unit').value.trim(),
    range: document.getElementById('lc_range').value.trim(),
    normalText: document.getElementById('lc_normal').value.trim(),
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast('Test added');
  manageLabCatalog();
}
async function delLabTest(id) {
  if (!confirm('Delete this test?')) return;
  await db.collection('labTests').doc(id).delete();
  manageLabCatalog();
}
// ============================================================
// RADIOLOGY MODULE
// ============================================================
async function viewRadiology(c) {
  const [ordersSnap, catalogSnap] = await Promise.all([db.collection('radiologyOrders').orderBy('createdAt', 'desc').limit(100).get(), db.collection('radiologyTests').orderBy('name').get()]);
  const orders = ordersSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  CACHE.radiologyTests = catalogSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  const pending = orders.filter(o => o.status === 'pending');
  const completed = orders.filter(o => o.status === 'ready');
  const studyLine = o => {
    let s = esc(o.study || '');
    if (o.category) s += ` · <span class="text-gray-500">${esc(o.category)}</span>`;
    if (o.side) s += ` · <b class="text-red-600">Side: ${esc(o.side).toUpperCase()}</b>`;
    return s;
  };
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4">
      <h2 class="text-2xl font-bold">Radiology</h2>
      <div class="flex gap-2">
        <button onclick="radNewOrderModal()" class="btn btn-primary">+ New Imaging Order</button>
        <button onclick="manageRadCatalog()" class="btn btn-secondary">⚙ Catalog</button>
      </div>
    </div>

    <div id="radiologyAppointmentReminders"></div>
    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Pending (${pending.length})</h3>
      ${pending.length ? `<table><thead><tr><th>Date</th><th>Patient</th><th>Study</th><th></th></tr></thead><tbody>
        ${pending.map(o => {
    const p = CACHE.patients.find(x => x.id === o.patientId);
    return `<tr>
            <td>${fmtDate(o.createdAt)}</td>
            <td>${esc(p ? patientName(p) : '—')}</td>
            <td>${studyLine(o)}</td>
            <td><button onclick="radReportModal('${o.id}')" class="text-blue-600 text-sm">Enter Report</button></td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No pending imaging.</p>'}
    </div>

    <div class="card p-4">
      <h3 class="font-semibold mb-2">Completed</h3>
      ${completed.length ? `<table><thead><tr><th>Date</th><th>Patient</th><th>Study</th><th></th></tr></thead><tbody>
        ${completed.map(o => {
    const p = CACHE.patients.find(x => x.id === o.patientId);
    return `<tr>
            <td>${fmtDate(o.completedAt || o.createdAt)}</td>
            <td>${esc(p ? patientName(p) : '—')}</td>
            <td>${studyLine(o)}</td>
            <td><button onclick="radReportView('${o.id}')" class="text-blue-600 text-sm">View</button></td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No completed studies.</p>'}
    </div>`;
  renderAppointmentReminders(c.querySelector('#radiologyAppointmentReminders'));
}
function radSelectPatient(pid) {
  radNewOrderModal(pid);
}
function radNewOrderModal(pid) {
  const studies = CACHE.radiologyTests;
  const groups = {};
  studies.forEach(s => {
    const cat = (s.category || 'Uncategorized').trim() || 'Uncategorized';
    if (!groups[cat]) groups[cat] = [];
    groups[cat].push(s);
  });
  const categories = Object.keys(groups).sort();
  openModal(`
    <h3 class="text-xl font-bold mb-4">New Imaging Order</h3>
    <div class="mb-3">
      <label class="label">Patient *</label>
      <input id="ro_patient" class="input" placeholder="Type name…" ${pid ? 'disabled' : ''}>
      <div id="ro_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>
    <div class="mb-3">
      <label class="label">Study *</label>
      ${studies.length ? `<select id="ro_study" class="input">
        <option value="">— Select —</option>
        ${categories.map(cat => `
          <optgroup label="${esc(cat)}">
            ${groups[cat].map(s => `<option value="${esc(s.name)}" data-cat="${esc(cat)}" data-price="${s.price || 0}">${esc(s.name)}${s.price ? ' — KES ' + s.price : ''}</option>`).join('')}
          </optgroup>
        `).join('')}
      </select>` : '<input id="ro_study" class="input" placeholder="e.g. Chest PA">'}
    </div>
    <div class="mb-3">
      <label class="label">Side / Laterality (optional)</label>
      <select id="ro_side" class="input">
        <option value="">—</option>
        <option>Left</option>
        <option>Right</option>
        <option>Bilateral</option>
      </select>
    </div>
    <div class="mb-3">
      <label class="label">Clinical Indication</label>
      <textarea id="ro_indication" class="input" rows="3" placeholder="e.g. suspected pneumonia, trauma, fever of unknown origin"></textarea>
    </div>
    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveRadOrder()" class="btn btn-primary">Create Order</button>
    </div>
  `);
  patientPicker('ro_patient', () => {});
  if (pid) {
    const p = CACHE.patients.find(x => x.id === pid);
    if (p) {
      const inp = document.getElementById('ro_patient');
      inp.value = patientName(p);
      inp.dataset.patientId = pid;
    }
  }
}
async function saveRadOrder() {
  const inp = document.getElementById('ro_patient');
  const patientId = inp.dataset.patientId;
  if (!patientId) return toast('Select patient', 'error');
  const studyEl = document.getElementById('ro_study');
  const study = studyEl.value.trim();
  if (!study) return toast('Select study', 'error');
  let category = '';
  if (studyEl.tagName === 'SELECT') {
    var _opt$dataset;
    const opt = studyEl.options[studyEl.selectedIndex];
    category = (opt === null || opt === void 0 || (_opt$dataset = opt.dataset) === null || _opt$dataset === void 0 ? void 0 : _opt$dataset.cat) || '';
  }
  const visit = await getOrCreateTodayVisit(patientId);
  await db.collection('radiologyOrders').add({
    patientId,
    visitId: visit.id,
    date: todayStr(),
    study,
    category,
    side: document.getElementById('ro_side').value,
    indication: document.getElementById('ro_indication').value.trim(),
    status: 'pending',
    orderedBy: CURRENT_USER.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast('Imaging order created', 'success');
  closeModal();
  renderView('radiology');
}
function radiologyImageHtml(image) {
  if (!image || typeof image.dataUrl !== 'string' || image.dataUrl.length > 700000 || !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(image.dataUrl)) return '';
  return '<figure style="margin:16px 0;break-inside:avoid"><figcaption>Attached image - ' + esc(image.name || 'Radiology image') + '</figcaption><img alt="Attached radiology image" src="' + image.dataUrl + '" style="display:block;max-width:100%;max-height:700px;object-fit:contain;margin-top:8px"></figure>';
}
async function readRadiologyImage(file) {
  if (!file || file.size > 500 * 1024 || !file.size) throw new Error('Choose a JPG or PNG image up to 500 KB.');
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the image. Try selecting it again.'));
    reader.readAsDataURL(file);
  });
  const raw = atob(dataUrl.split(',')[1] || '');
  const type = raw.slice(0, 8) === '\x89PNG\r\n\x1a\n' ? 'image/png' : raw.charCodeAt(0) === 255 && raw.charCodeAt(1) === 216 && raw.charCodeAt(2) === 255 ? 'image/jpeg' : '';
  if (!type) throw new Error('Choose a valid JPG or PNG image.');
  const image = {
    name: String(file.name || 'Radiology image').slice(0, 180),
    type,
    size: file.size,
    dataUrl: 'data:' + type + ';base64,' + dataUrl.split(',')[1]
  };
  await new Promise((resolve, reject) => {
    const photo = new Image();
    photo.onload = () => photo.naturalWidth && photo.naturalHeight ? resolve() : reject(new Error('The image is empty.'));
    photo.onerror = () => reject(new Error('This image could not be opened. Export it as JPG or PNG.'));
    photo.src = image.dataUrl;
  });
  return image;
}
async function previewRadiologyImage(input) {
  const preview = document.getElementById('rr_image_preview'),
    feedback = document.getElementById('rr_image_status');
  if (!input.files.length) {
    preview.innerHTML = '';
    feedback.textContent = '';
    return;
  }
  feedback.textContent = 'Opening image...';
  try {
    const file = input.files[0],
      image = await readRadiologyImage(file);
    if (!input.isConnected || input.files[0] !== file) return;
    preview.innerHTML = radiologyImageHtml(image);
    feedback.textContent = 'Image ready. Save the report to attach it.';
  } catch (error) {
    if (input.isConnected) {
      preview.innerHTML = '';
      feedback.textContent = error.message;
    }
  }
}
async function radReportModal(orderId) {
  if (!['admin', 'doctor', 'radiology', 'radio'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Radiology access required', 'error');
  const doc = await db.collection('radiologyOrders').doc(orderId).get();
  const o = doc.data();
  const p = CACHE.patients.find(x => x.id === o.patientId);
  openModal(`
    <h3 class="text-xl font-bold mb-3">Imaging Report</h3>
    <div class="bg-blue-50 border border-blue-200 rounded p-3 mb-3 text-sm">
      <div><b>Patient:</b> ${esc(p ? patientName(p) : '—')}</div>
      <div><b>Study:</b> ${esc(o.study)} ${o.category ? `· ${esc(o.category)}` : ''}</div>
      ${o.side ? `<div><b>Side:</b> <span class="text-red-700 font-bold text-base">${esc(o.side).toUpperCase()}</span></div>` : ''}
    </div>
    ${o.indication ? `<div class="bg-yellow-50 border border-yellow-200 rounded p-3 mb-3 text-sm"><b>Clinical Indication:</b> ${esc(o.indication)}</div>` : ''}
    <div class="mb-3"><label class="label">Findings *</label><textarea id="rr_findings" class="input" rows="4">${esc(o.findings || '')}</textarea></div>
    <div class="mb-3"><label class="label">Impression / Conclusion</label><textarea id="rr_impression" class="input" rows="2">${esc(o.impression || '')}</textarea></div>

    <div class="mb-3">
      <label class="label" for="rr_image">Attach image (optional)</label>
      <input id="rr_image" type="file" class="input" accept="image/jpeg,image/png,.jpg,.jpeg,.png" onchange="previewRadiologyImage(this)">
      <p class="text-sm text-gray-600">One JPG or PNG, up to 500 KB. Original quality is preserved. DICOM files are not supported.</p>
      ${o.radiologyImage ? radiologyImageHtml(o.radiologyImage) + '<label><input id="rr_image_remove" type="checkbox"> Remove the saved image</label>' : ''}
      <div id="rr_image_preview"></div><p id="rr_image_status" role="status" class="text-sm"></p>
    </div>
    <div class="flex justify-end gap-2">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button id="rr_save" onclick="saveRadReport('${orderId}')" class="btn btn-primary">Save & Mark Ready</button>
    </div>
  `);
}
async function saveRadReport(orderId) {
  var _document$getElementB4;
  if (!['admin', 'doctor', 'radiology', 'radio'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Radiology access required', 'error');
  const uid = CURRENT_USER.uid,
    button = document.getElementById('rr_save');
  if (!button || button.disabled) return;
  const findings = document.getElementById('rr_findings').value.trim();
  const impression = document.getElementById('rr_impression').value.trim();
  if (!findings) return toast('Findings required', 'error');
  const file = document.getElementById('rr_image').files[0];
  const remove = (_document$getElementB4 = document.getElementById('rr_image_remove')) === null || _document$getElementB4 === void 0 ? void 0 : _document$getElementB4.checked;
  button.disabled = true;
  try {
    const update = {
      findings,
      impression,
      status: 'ready',
      completedAt: firebase.firestore.FieldValue.serverTimestamp(),
      completedBy: uid
    };
    if (file) update.radiologyImage = await readRadiologyImage(file);else if (remove) update.radiologyImage = firebase.firestore.FieldValue.delete();
    if (new TextEncoder().encode(JSON.stringify(update)).length > 850000) throw new Error('The report is too large. Shorten the text or choose a smaller image.');
    if (!button.isConnected || (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.uid) !== uid) return;
    await db.collection('radiologyOrders').doc(orderId).update(update);
    toast('Report saved', 'success');
    if (button.isConnected) {
      closeModal();
      renderView('radiology');
    }
  } catch (error) {
    if (button.isConnected) toast(error.message || 'Could not save the report. Check your connection and try again.', 'error');
  } finally {
    button.disabled = false;
  }
}
async function radReportView(orderId) {
  const doc = await db.collection('radiologyOrders').doc(orderId).get();
  const o = doc.data();
  const p = CACHE.patients.find(x => x.id === o.patientId);
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Imaging Report</h3>
      <div><button onclick="printElement('#printArea')" class="btn btn-secondary text-sm">🖨 Print</button>
      ${['admin', 'doctor', 'radiology', 'radio'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) ? '<button class="btn btn-secondary text-sm" onclick="radReportModal(\'' + orderId + '\')">Edit / attach image</button>' : ''}
      <button onclick="closeModal()" class="btn btn-secondary text-sm">Close</button></div>
    </div>
    <div id="printArea">
     <div class="text-center mb-4">
  <img src="logo.png" alt="Logo" style="max-width:280px;max-height:140px;margin:0 auto .6rem auto;display:block">
  <h2 class="text-2xl font-bold">StraightUpMedical</h2>
  <p class="text-sm text-gray-500">Radiology Report</p>
</div> 
      <table class="mb-3"><tbody>
        <tr><td><b>Patient:</b></td><td>${esc(p ? patientName(p) : '—')}</td>
            <td><b>Date:</b></td><td>${fmtDate(o.completedAt || o.createdAt)}</td></tr>
        <tr><td><b>Study:</b></td><td>${esc(o.study)} ${o.bodyPart ? `— ${esc(o.bodyPart)}` : ''} ${o.side ? `<b>(${esc(o.side).toUpperCase()})</b>` : ''}</td>
            <td><b>Category:</b></td><td>${esc(o.category || '—')}</td></tr>
        <tr><td><b>Number:</b></td><td>${esc((p === null || p === void 0 ? void 0 : p.number) || '')}</td>
            <td><b>Indication:</b></td><td>${esc(o.indication || '—')}</td></tr>
      </tbody></table>
      <p><b>Findings:</b></p><p class="whitespace-pre-wrap mb-3">${esc(o.findings || '')}</p>
      <p><b>Impression:</b></p><p class="whitespace-pre-wrap">${esc(o.impression || '')}</p>
      ${radiologyImageHtml(o.radiologyImage)}
    </div>
  `);
}
async function manageRadCatalog() {
  const snap = await db.collection('radiologyTests').orderBy('name').get();
  const items = snap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Radiology Catalog</h3>
      <button onclick="closeModal()" class="btn btn-secondary">Close</button>
    </div>
    <div class="grid grid-cols-12 gap-2 mb-3">
      <input id="rc_name" class="input col-span-5" placeholder="Study (e.g. Chest X-Ray PA)">
      <input id="rc_category" class="input col-span-3" placeholder="Category (e.g. X-Ray)">
      <input id="rc_price" type="number" class="input col-span-2" placeholder="KES">
      <button onclick="addRadTest()" class="btn btn-primary col-span-2">+ Add</button>
    </div>
    <div class="max-h-96 overflow-y-auto">
    <table><thead><tr><th>Study</th><th>Category</th><th>Price</th><th></th></tr></thead><tbody>
      ${items.length ? items.map(t => `<tr id="rc_row_${t.id}">
        <td><input class="input rc-edit-name" value="${esc(t.name)}" style="display:none"><span class="rc-view-name">${esc(t.name)}</span></td>
        <td><input class="input rc-edit-cat" value="${esc(t.category || '')}" style="display:none"><span class="rc-view-cat">${esc(t.category || '—')}</span></td>
        <td><input type="number" class="input rc-edit-price" value="${t.price || 0}" style="display:none"><span class="rc-view-price">${t.price || 0}</span></td>
        <td class="whitespace-nowrap">
          <button class="rc-edit-btn text-blue-600 text-sm" onclick="editRadRow('${t.id}')">Edit</button>
          <button class="rc-save-btn text-green-600 text-sm hidden" onclick="saveRadRow('${t.id}')">Save</button>
          <button class="rc-cancel-btn text-gray-500 text-sm hidden" onclick="cancelRadRow('${t.id}')">Cancel</button>
          <button class="rc-del-btn text-red-600 text-sm ml-2" onclick="delRadTest('${t.id}')">Delete</button>
        </td>
      </tr>`).join('') : '<tr><td colspan="4" class="text-center py-6 text-gray-400">No studies yet. Add one above.</td></tr>'}
    </tbody></table>
    </div>
  `, 'max-w-3xl');
}
function editRadRow(id) {
  const row = document.getElementById('rc_row_' + id);
  row.querySelectorAll('.rc-edit-name, .rc-edit-cat, .rc-edit-price').forEach(i => i.style.display = '');
  row.querySelectorAll('.rc-view-name, .rc-view-cat, .rc-view-price').forEach(s => s.style.display = 'none');
  row.querySelector('.rc-edit-btn').classList.add('hidden');
  row.querySelector('.rc-del-btn').classList.add('hidden');
  row.querySelector('.rc-save-btn').classList.remove('hidden');
  row.querySelector('.rc-cancel-btn').classList.remove('hidden');
}
function cancelRadRow(id) {
  const row = document.getElementById('rc_row_' + id);
  row.querySelectorAll('.rc-edit-name, .rc-edit-cat, .rc-edit-price').forEach(i => i.style.display = 'none');
  row.querySelectorAll('.rc-view-name, .rc-view-cat, .rc-view-price').forEach(s => s.style.display = '');
  row.querySelector('.rc-edit-btn').classList.remove('hidden');
  row.querySelector('.rc-del-btn').classList.remove('hidden');
  row.querySelector('.rc-save-btn').classList.add('hidden');
  row.querySelector('.rc-cancel-btn').classList.add('hidden');
}
async function saveRadRow(id) {
  const row = document.getElementById('rc_row_' + id);
  const name = row.querySelector('.rc-edit-name').value.trim();
  if (!name) return toast('Name required', 'error');
  const category = row.querySelector('.rc-edit-cat').value.trim();
  const price = parseFloat(row.querySelector('.rc-edit-price').value) || 0;
  try {
    await db.collection('radiologyTests').doc(id).update({
      name,
      category,
      price
    });
    toast('Updated', 'success');
    row.querySelector('.rc-view-name').textContent = name;
    row.querySelector('.rc-view-cat').textContent = category || '—';
    row.querySelector('.rc-view-price').textContent = price;
    cancelRadRow(id);
  } catch (e) {
    console.error(e);
    toast('Update failed: ' + e.message, 'error');
  }
}
async function addRadTest() {
  const name = document.getElementById('rc_name').value.trim();
  if (!name) return toast('Name required', 'error');
  try {
    await db.collection('radiologyTests').add({
      name,
      category: document.getElementById('rc_category').value.trim(),
      price: parseFloat(document.getElementById('rc_price').value) || 0,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    toast('Study added', 'success');
    manageRadCatalog();
  } catch (e) {
    console.error(e);
    toast('Add failed: ' + e.message, 'error');
  }
}
async function delRadTest(id) {
  if (!confirm('Delete this study?')) return;
  try {
    await db.collection('radiologyTests').doc(id).delete();
    toast('Deleted', 'success');
    manageRadCatalog();
  } catch (e) {
    console.error(e);
    toast('Delete failed: ' + e.message, 'error');
  }
}
// ============================================================
// REFERRAL MODULE
// ============================================================
async function viewReferral(c) {
  await refreshPatients();
  const snap = await db.collection('referrals').orderBy('createdAt', 'desc').limit(100).get();
  const items = snap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  const todayRefs = items.filter(r => r.date === todayStr());
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4">
      <h2 class="text-2xl font-bold">Referrals</h2>
      <button onclick="referralNewModal()" class="btn btn-primary">+ New Referral</button>
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Today's Referrals (${todayRefs.length})</h3>
      ${todayRefs.length ? `<table><thead><tr>
        <th>Time</th><th>Patient</th><th>Referred To</th><th>Reason</th><th></th>
      </tr></thead><tbody>
        ${todayRefs.map(r => {
    const p = CACHE.patients.find(x => x.id === r.patientId);
    return `<tr>
            <td>${fmtDate(r.createdAt)}</td>
            <td>${esc(p ? patientName(p) : r.patientName || '—')}</td>
            <td>${esc(r.referredTo || '—')}</td>
            <td class="text-gray-600">${esc((r.reason || '').slice(0, 60))}${(r.reason || '').length > 60 ? '…' : ''}</td>
            <td><button onclick="referralPrint('${r.id}')" class="text-blue-600 text-sm">Print</button></td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No referrals today.</p>'}
    </div>

    <div class="card p-4">
      <h3 class="font-semibold mb-2">All Referrals (last 100)</h3>
      ${items.length ? `<table><thead><tr>
        <th>Date</th><th>Patient</th><th>Referred To</th><th>Doctor</th><th></th>
      </tr></thead><tbody>
        ${items.map(r => {
    const p = CACHE.patients.find(x => x.id === r.patientId);
    return `<tr>
            <td>${esc(r.date || '')}</td>
            <td>${esc(p ? patientName(p) : r.patientName || '—')}</td>
            <td>${esc(r.referredTo || '—')}</td>
            <td>${esc(r.doctorName || '')}</td>
            <td><button onclick="referralPrint('${r.id}')" class="text-blue-600 text-sm">Print</button></td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No referrals yet.</p>'}
    </div>`;
}
function referralSelectPatient(pid) {
  referralNewModal(pid);
}
function referralNewModal(pid) {
  const p = pid ? CACHE.patients.find(x => x.id === pid) : null;
  const today = todayStr();
  const age = p ? p.age || (p.dob ? Math.floor((Date.now() - new Date(p.dob)) / 3.154e10) : '') : '';
  openModal(`
    <h3 class="text-xl font-bold mb-4">New Referral</h3>

    <h4 class="font-semibold text-sm mb-2 text-gray-700">Patient Details</h4>
    <div class="mb-3">
      <label class="label">Patient *</label>
      <input id="rf_patient" class="input" placeholder="Type name…" ${pid ? 'disabled' : ''} value="${p ? esc(patientName(p)) : ''}" data-patient-id="${pid || ''}">
      <div id="rf_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>

    <div class="grid grid-cols-2 gap-3 mb-3">
      <div><label class="label">Gender</label><input id="rf_gender" class="input" value="${p ? esc(p.gender || '') : ''}"></div>
      <div><label class="label">Age</label><input id="rf_age" class="input" value="${age}"></div>
      <div><label class="label">Date</label><input id="rf_date" type="date" class="input" value="${today}"></div>
      <div><label class="label">Next of Kin</label><input id="rf_kin" class="input" value="${p ? esc(p.kin || '') : ''}"></div>
      <div class="col-span-2"><label class="label">Address</label><input id="rf_Address" class="input" value="${p ? esc(p.address || '') : ''}"></div>
      <div class="col-span-2"><label class="label">Referred To (facility / department)</label><input id="rf_to" class="input" placeholder="e.g. Kenyatta National Hospital — Orthopedics"></div>
    </div>

    <h4 class="font-semibold text-sm mb-2 mt-4 text-gray-700">Clinical Details</h4>
    <div class="grid grid-cols-1 gap-3">
      <div><label class="label">Presenting Symptoms and Signs</label><textarea id="rf_symptoms" class="input" rows="3"></textarea></div>
      <div><label class="label">Management Done</label><textarea id="rf_management" class="input" rows="3"></textarea></div>
      <div><label class="label">Medication / Instructions</label><textarea id="rf_meds" class="input" rows="3"></textarea></div>
      <div><label class="label">Reason for Referral</label><textarea id="rf_reason" class="input" rows="3"></textarea></div>
    </div>

    <h4 class="font-semibold text-sm mb-2 mt-4 text-gray-700">Signing Provider</h4>
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Provider Name *</label><input id="rf_doctor" class="input" required value="" placeholder="Enter provider's full name"></div>
      <div><label class="label">Signature</label><input id="rf_signature" class="input" placeholder="Type initials or leave blank"></div>
      <div><label class="label">Date</label><input id="rf_sigDate" type="date" class="input" value="${today}"></div>
    </div>

    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveReferral()" class="btn btn-primary">Save & Print Referral</button>
    </div>
  `, 'max-w-3xl');
  patientPicker('rf_patient', pt => {
    const age = pt.age || (pt.dob ? Math.floor((Date.now() - new Date(pt.dob)) / 3.154e10) : '');
    document.getElementById('rf_gender').value = pt.gender || '';
    document.getElementById('rf_age').value = age;
    document.getElementById('rf_kin').value = pt.kin || '';
    document.getElementById('rf_Address').value = pt.address || '';
  });
  if (pid && p) {
    const inp = document.getElementById('rf_patient');
    inp.dataset.patientId = pid;
  }
}
async function saveReferral() {
  const inp = document.getElementById('rf_patient');
  const patientId = inp.dataset.patientId;
  if (!patientId) return toast('Select patient', 'error');
  const referredTo = document.getElementById('rf_to').value.trim();
  if (!referredTo) return toast('Referred-to facility is required', 'error');
  const reason = document.getElementById('rf_reason').value.trim();
  if (!reason) return toast('Reason for referral is required', 'error');
  const providerName = document.getElementById('rf_doctor').value.trim();
  if (!providerName) return toast('Provider name is required', 'error');
  const p = CACHE.patients.find(x => x.id === patientId);
  const data = {
    patientId,
    patientName: p ? patientName(p) : inp.value.trim(),
    gender: document.getElementById('rf_gender').value.trim(),
    age: document.getElementById('rf_age').value.trim(),
    date: document.getElementById('rf_date').value,
    kin: document.getElementById('rf_kin').value.trim(),
    Address: document.getElementById('rf_Address').value.trim(),
    referredTo,
    symptoms: document.getElementById('rf_symptoms').value.trim(),
    management: document.getElementById('rf_management').value.trim(),
    medications: document.getElementById('rf_meds').value.trim(),
    reason,
    doctorName: providerName,
    signature: document.getElementById('rf_signature').value.trim(),
    sigDate: document.getElementById('rf_sigDate').value,
    createdBy: CURRENT_USER.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  };
  const ref = await db.collection('referrals').add(data);
  toast('Referral saved', 'success');
  closeModal();
  renderView('referral');
  setTimeout(() => referralPrint(ref.id), 300);
}
async function referralPrint(id) {
  const doc = await db.collection('referrals').doc(id).get();
  if (!doc.exists) return toast('Referral not found', 'error');
  const r = doc.data();
  const p = CACHE.patients.find(x => x.id === r.patientId);
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Referral Letter</h3>
      <div><button onclick="printElement('#printArea')" class="btn btn-primary text-sm">🖨 Print</button>
      <button onclick="closeModal()" class="btn btn-secondary text-sm">Close</button></div>
    </div>

    <div id="printArea" style="font-family:Georgia,serif;padding:2rem;line-height:1.6">
     <div style="text-align:center;border-bottom:2px solid #333;padding-bottom:.5rem;margin-bottom:1rem">
  <img src="logo.png" alt="Logo" style="max-width:300px;max-height:150px;margin-bottom:.6rem">
  <h1 style="margin:0;font-size:20px">StraightUpMedical</h1>
  <p style="margin:0;font-size:12px;color:#555">Referral Letter</p>
</div> 

      <p style="margin:0 0 .5rem 0"><b>Date:</b> ${esc(r.date || '')}</p>
      <p style="margin:0 0 .5rem 0"><b>To:</b> ${esc(r.referredTo || '')}</p>

      <table style="width:100%;border:none;margin:1rem 0;font-size:14px">
        <tr>
          <td style="border:none;padding:2px"><b>Patient Name:</b> ${esc(r.patientName || '')}</td>
          <td style="border:none;padding:2px"><b>Gender:</b> ${esc(r.gender || '—')}</td>
        </tr>
        <tr>
          <td style="border:none;padding:2px"><b>Age:</b> ${esc(r.age || '—')}</td>
          <td style="border:none;padding:2px"><b>Next of Kin:</b> ${esc(r.kin || '—')}</td>
        </tr>
        <tr>
          <td style="border:none;padding:2px" colspan="2"><b>Address:</b> ${esc(r.Address || '—')}</td>
        </tr>
      </table>

      <p style="margin:1rem 0 .3rem 0"><b>Presenting Symptoms and Signs:</b></p>
      <p style="margin:0 0 1rem 0;white-space:pre-wrap">${esc(r.symptoms || '—')}</p>

      <p style="margin:1rem 0 .3rem 0"><b>Management Done:</b></p>
      <p style="margin:0 0 1rem 0;white-space:pre-wrap">${esc(r.management || '—')}</p>

      <p style="margin:1rem 0 .3rem 0"><b>Medication / Instructions:</b></p>
      <p style="margin:0 0 1rem 0;white-space:pre-wrap">${esc(r.medications || '—')}</p>

      <p style="margin:1rem 0 .3rem 0"><b>Reason for Referral:</b></p>
      <p style="margin:0 0 2rem 0;white-space:pre-wrap">${esc(r.reason || '—')}</p>

      <div style="margin-top:3rem">
        <p style="margin:0"><b>Provider:</b> ${esc(r.doctorName || '')}</p>
        <p style="margin:0"><b>Signature:</b> ${esc(r.signature || '____________________')}</p>
        <p style="margin:0"><b>Date:</b> ${esc(r.sigDate || r.date || '')}</p>
      </div>
    </div>
  `, 'max-w-3xl');
}
// ============================================================
// APPOINTMENTS MODULE
// ============================================================
let APPT_DATE = new Date().toISOString().slice(0, 10);
async function viewAppointments(c) {
  const selectedDate = APPT_DATE;
  const [apptSnap, docsSnap] = await Promise.all([db.collection('appointments').where('date', '==', selectedDate).get(), db.collection('users').where('role', '==', 'doctor').get()]);
  const appts = apptSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  })).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  CACHE.doctors = docsSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));

  // day navigation helpers
  const yesterday = new Date(selectedDate);
  yesterday.setDate(yesterday.getDate() - 1);
  const tomorrow = new Date(selectedDate);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const yStr = yesterday.toISOString().slice(0, 10);
  const tStr = tomorrow.toISOString().slice(0, 10);
  const todayS = todayStr();
  const counts = {
    scheduled: appts.filter(a => a.status === 'scheduled').length,
    checkedin: appts.filter(a => a.status === 'checked-in').length,
    completed: appts.filter(a => a.status === 'completed').length,
    cancelled: appts.filter(a => a.status === 'cancelled' || a.status === 'no-show').length
  };
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4 flex-wrap gap-2">
      <h2 class="text-2xl font-bold">Appointments</h2>
      <div class="flex gap-2">
        <button onclick="apptQuickJump('${yStr}')" class="btn btn-secondary text-sm">← Prev</button>
        <button onclick="apptQuickJump('${todayS}')" class="btn btn-secondary text-sm">Today</button>
        <button onclick="apptQuickJump('${tStr}')" class="btn btn-secondary text-sm">Next →</button>
        <button onclick="newApptModal()" class="btn btn-primary">+ Book Appointment</button>
      </div>
    </div>

    <div id="appointmentPageReminders"></div>
    <div class="card p-4 mb-4">
      <div class="flex items-center gap-4 flex-wrap">
        <div>
          <label class="label">Date</label>
          <input type="date" class="input" style="width:auto" value="${selectedDate}" onchange="apptQuickJump(this.value)">
        </div>
        <div class="flex gap-3 text-sm">
          <span class="badge bg-blue-100 text-blue-700">Scheduled: ${counts.scheduled}</span>
          <span class="badge bg-yellow-100 text-yellow-700">Checked-in: ${counts.checkedin}</span>
          <span class="badge bg-green-100 text-green-700">Completed: ${counts.completed}</span>
          <span class="badge bg-gray-200 text-gray-700">Cancelled/No-show: ${counts.cancelled}</span>
        </div>
        <button onclick="printApptSchedule()" class="btn btn-secondary text-sm ml-auto">🖨 Print Schedule</button>
      </div>
    </div>

    <div class="card p-4" id="apptList">
      <h3 class="font-semibold mb-2">${fmtDate(new Date(selectedDate))} (${appts.length})</h3>
      ${appts.length ? `<table><thead><tr>
        <th>Time</th><th>Patient</th><th>Doctor</th><th>Reason</th><th>Status</th><th></th>
      </tr></thead><tbody>
        ${appts.map(a => {
    const p = CACHE.patients.find(x => x.id === a.patientId);
    const doc = CACHE.doctors.find(x => x.id === a.doctorId);
    const statusColor = a.status === 'completed' ? 'bg-green-100 text-green-700' : a.status === 'checked-in' ? 'bg-yellow-100 text-yellow-700' : a.status === 'cancelled' || a.status === 'no-show' ? 'bg-gray-200 text-gray-700' : 'bg-blue-100 text-blue-700';
    return `<tr>
            <td><b>${esc(a.time || '—')}</b></td>
            <td>${esc(p ? patientName(p) : a.patientName || '—')}</td>
            <td>${esc(doc ? doc.name || doc.email : '—')}</td>
            <td class="text-gray-600">${esc((a.reason || '').slice(0, 60))}</td>
            <td><span class="badge ${statusColor}">${esc(a.status || 'scheduled')}</span></td>
            <td class="whitespace-nowrap">
              ${a.status === 'scheduled' ? `<button onclick="apptSetStatus('${a.id}','checked-in')" class="text-blue-600 text-sm">Check in</button>` : ''}
              ${a.status === 'checked-in' ? `<button onclick="apptSetStatus('${a.id}','completed')" class="text-green-600 text-sm">Complete</button>` : ''}
              ${a.status === 'scheduled' || a.status === 'checked-in' ? `<button onclick="apptSetStatus('${a.id}','cancelled')" class="text-red-600 text-sm ml-2">Cancel</button>` : ''}
            </td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No appointments for this day. Click "+ Book Appointment".</p>'}
    </div>`;
  renderAppointmentReminders(c.querySelector('#appointmentPageReminders'));
}
function apptQuickJump(dateStr) {
  APPT_DATE = dateStr;
  renderView('appointments');
}
async function newApptModal() {
  await refreshPatients();
  if (!CACHE.doctors) {
    const docsSnap = await db.collection('users').where('role', '==', 'doctor').get();
    CACHE.doctors = docsSnap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));
  }
  openModal(`
    <h3 class="text-xl font-bold mb-4">Book Appointment</h3>
    <div class="mb-3">
      <label class="label">Patient *</label>
      <input id="ap_patient" class="input" placeholder="Type name…">
      <div id="ap_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>
    <div class="grid grid-cols-2 gap-3">
      <div>
        <label class="label">Doctor</label>
        <select id="ap_doctor" class="input">
          <option value="">— Any —</option>
          ${CACHE.doctors.map(d => `<option value="${d.id}">${esc(d.name || d.email)}</option>`).join('')}
        </select>
      </div>
      <div><label class="label">Clinic area</label>
        <select id="ap_department" class="input">
          <option value="consultation">Consultation</option><option value="laboratory">Laboratory</option>
          <option value="radiology">Radiology</option><option value="orthopedics">Orthopedics</option>
        </select>
      </div>
      <div><label class="label">Date *</label><input id="ap_date" type="date" class="input" value="${APPT_DATE}"></div>
      <div><label class="label">Time *</label><input id="ap_time" type="time" class="input" value="09:00"></div>
      <div><label class="label">Phone (for reminder)</label><input id="ap_phone" class="input"></div>
      <div class="col-span-2"><label class="label">Reason / Notes</label><textarea id="ap_reason" class="input" rows="2" placeholder="e.g. Follow-up, review of lab results"></textarea></div>
    </div>
    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveAppt()" class="btn btn-primary">Book</button>
    </div>
  `, 'max-w-2xl');
  patientPicker('ap_patient', p => {
    const ph = document.getElementById('ap_phone');
    if (ph && p.phone) ph.value = p.phone;
  });
}
async function saveAppt() {
  const inp = document.getElementById('ap_patient');
  const patientId = inp.dataset.patientId;
  if (!patientId) return toast('Select patient', 'error');
  const date = document.getElementById('ap_date').value;
  const time = document.getElementById('ap_time').value;
  if (!date || !time) return toast('Date and time required', 'error');
  const p = CACHE.patients.find(x => x.id === patientId);
  await db.collection('appointments').add({
    patientId,
    patientName: p ? patientName(p) : inp.value.trim(),
    doctorId: document.getElementById('ap_doctor').value,
    department: document.getElementById('ap_department').value,
    date,
    time,
    phone: document.getElementById('ap_phone').value.trim(),
    reason: document.getElementById('ap_reason').value.trim(),
    status: 'scheduled',
    createdBy: CURRENT_USER.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast('Appointment booked', 'success');
  closeModal();
  APPT_DATE = date;
  renderView('appointments');
}
async function apptSetStatus(id, status) {
  const reminderStatus = status === 'completed' ? 'seen' : status === 'cancelled' ? 'cancelled' : null;
  const update = {
    status,
    [`${status.replace('-', '')}At`]: firebase.firestore.FieldValue.serverTimestamp(),
    [`${status.replace('-', '')}By`]: CURRENT_USER.uid
  };
  if (reminderStatus) update.reminderStatus = reminderStatus;
  await db.collection('appointments').doc(id).update(update);
  toast(`Marked ${status}`, 'success');
  renderView('appointments');
}
function printApptSchedule() {
  const el = document.getElementById('apptList');
  if (!el) return toast('Nothing to print', 'error');
  printElement(`
    <div style="font-family:system-ui;padding:2rem;max-width:800px;margin:auto">
      <div style="text-align:center;border-bottom:2px solid #333;padding-bottom:.5rem;margin-bottom:1rem">
        <img src="logo.png" alt="Logo" style="max-width:220px;max-height:100px;margin-bottom:.5rem">
        <h1 style="margin:0;font-size:20px">StraightUpMedical</h1>
        <p style="margin:0;font-size:12px;color:#555">Appointment Schedule — ${APPT_DATE}</p>
      </div>
      ${el.innerHTML}
    </div>
  `);
}
// ============================================================
// QUEUE MODULE
// ============================================================
async function viewQueue(c) {
  await refreshPatients();
  const today = todayStr();
  const snap = await db.collection('queue').where('date', '==', today).get();
  const tokens = snap.docs.map(d => ({
    id: d.id,
    ...d.data()
  })).sort((a, b) => (a.tokenNumber || 0) - (b.tokenNumber || 0));
  const waiting = tokens.filter(t => t.status === 'waiting');
  const inProgress = tokens.filter(t => t.status === 'in-consultation');
  const done = tokens.filter(t => t.status === 'done');
  const skipped = tokens.filter(t => t.status === 'no-show');
  const renderRow = (t, showActions) => {
    var _t$createdAt;
    const p = CACHE.patients.find(x => x.id === t.patientId);
    const minutes = (_t$createdAt = t.createdAt) !== null && _t$createdAt !== void 0 && _t$createdAt.toDate ? Math.floor((Date.now() - t.createdAt.toDate().getTime()) / 60000) : '';
    const statusColor = t.status === 'waiting' ? 'bg-yellow-100 text-yellow-700' : t.status === 'in-consultation' ? 'bg-blue-100 text-blue-700' : t.status === 'done' ? 'bg-green-100 text-green-700' : 'bg-gray-200 text-gray-700';
    return `<tr>
      <td><b class="text-lg">T${String(t.tokenNumber || 0).padStart(3, '0')}</b></td>
      <td>${esc(p ? patientName(p) : t.patientName || '—')}<br>
          <span class="text-xs text-gray-500">${esc((p === null || p === void 0 ? void 0 : p.number) || '')} · ${esc((p === null || p === void 0 ? void 0 : p.phone) || '')}</span></td>
      <td class="text-xs text-gray-500">${t.createdAt ? fmtDate(t.createdAt) : ''}${minutes !== '' ? `<br>${minutes} min ago` : ''}</td>
      <td><span class="badge ${statusColor}">${esc(t.status)}</span></td>
      <td class="whitespace-nowrap">
        ${showActions && t.status === 'waiting' ? `
          <button onclick="queueStart('${t.id}')" class="text-blue-600 text-sm">Start</button>
          <button onclick="queueNoShow('${t.id}')" class="text-gray-500 text-sm ml-2">No-show</button>
        ` : ''}
        ${showActions && t.status === 'in-consultation' ? `
          <button onclick="queueDone('${t.id}')" class="text-green-600 text-sm">Done</button>
        ` : ''}
        <button onclick="queuePrint('${t.id}')" class="text-gray-500 text-sm ml-2">Print</button>
      </td>
    </tr>`;
  };
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4 flex-wrap gap-2">
      <h2 class="text-2xl font-bold">Queue — ${fmtDate(new Date())}</h2>
      <div class="flex gap-2">
        <button onclick="newQueueToken()" class="btn btn-primary">+ New Token</button>
        <button onclick="printQueueBoard()" class="btn btn-secondary">🖨 Print Queue</button>
      </div>
    </div>

    <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
      <div class="card p-3 text-yellow-700 bg-yellow-50"><div class="text-xs">Waiting</div><div class="text-2xl font-bold">${waiting.length}</div></div>
      <div class="card p-3 text-blue-700 bg-blue-50"><div class="text-xs">In Consultation</div><div class="text-2xl font-bold">${inProgress.length}</div></div>
      <div class="card p-3 text-green-700 bg-green-50"><div class="text-xs">Done</div><div class="text-2xl font-bold">${done.length}</div></div>
      <div class="card p-3 text-gray-700 bg-gray-100"><div class="text-xs">No-show</div><div class="text-2xl font-bold">${skipped.length}</div></div>
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2 text-yellow-700">Waiting (${waiting.length})</h3>
      ${waiting.length ? `<table><thead><tr><th>Token</th><th>Patient</th><th>Waiting since</th><th>Status</th><th></th></tr></thead><tbody>
        ${waiting.map(t => renderRow(t, true)).join('')}
      </tbody></table>` : '<p class="text-gray-400">No one waiting.</p>'}
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2 text-blue-700">In Consultation (${inProgress.length})</h3>
      ${inProgress.length ? `<table><thead><tr><th>Token</th><th>Patient</th><th>Started</th><th>Status</th><th></th></tr></thead><tbody>
        ${inProgress.map(t => renderRow(t, true)).join('')}
      </tbody></table>` : '<p class="text-gray-400">None.</p>'}
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2 text-green-700">Done Today (${done.length})</h3>
      ${done.length ? `<div class="max-h-64 overflow-y-auto"><table><thead><tr><th>Token</th><th>Patient</th><th>Seen</th><th>Status</th><th></th></tr></thead><tbody>
        ${done.map(t => renderRow(t, false)).join('')}
      </tbody></table></div>` : '<p class="text-gray-400">None yet.</p>'}
    </div>

    ${skipped.length ? `<div class="card p-4">
      <h3 class="font-semibold mb-2 text-gray-500">No-show (${skipped.length})</h3>
      <table><thead><tr><th>Token</th><th>Patient</th><th>—</th><th>Status</th><th></th></tr></thead><tbody>
        ${skipped.map(t => renderRow(t, false)).join('')}
      </tbody></table>
    </div>` : ''}
  `;
}
async function nextQueueNumber() {
  const today = todayStr();
  const ref = db.collection('counters').doc('queue_' + today);
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const n = snap.exists ? (snap.data().last || 0) + 1 : 1;
    tx.set(ref, {
      last: n
    });
    return n;
  });
}
async function newQueueToken() {
  await refreshPatients();
  const nextNum = await nextQueueNumber();
  openModal(`
    <h3 class="text-xl font-bold mb-4">New Token</h3>
    <div class="text-center mb-4">
      <div class="text-xs text-gray-500">Next token number</div>
      <div class="text-4xl font-bold text-blue-700">T${String(nextNum).padStart(3, '0')}</div>
    </div>
    <div class="mb-3">
      <label class="label">Patient *</label>
      <input id="q_patient" class="input" placeholder="Type name…">
      <div id="q_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>
    <div class="mb-3">
      <label class="label">Reason / Complaint (optional)</label>
      <input id="q_reason" class="input" placeholder="e.g. Fever, follow-up">
    </div>
    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveQueueToken()" class="btn btn-primary">Assign Token</button>
    </div>
  `, 'max-w-md');
  patientPicker('q_patient', () => {});
}
async function saveQueueToken() {
  const inp = document.getElementById('q_patient');
  const patientId = inp.dataset.patientId;
  if (!patientId) return toast('Select patient', 'error');
  const p = CACHE.patients.find(x => x.id === patientId);
  const tokenNumber = await nextQueueNumber();
  const ref = await db.collection('queue').add({
    patientId,
    patientName: p ? patientName(p) : inp.value.trim(),
    tokenNumber,
    reason: document.getElementById('q_reason').value.trim(),
    status: 'waiting',
    date: todayStr(),
    createdBy: CURRENT_USER.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast(`Token T${String(tokenNumber).padStart(3, '0')} assigned`, 'success');
  closeModal();
  renderView('queue');
  setTimeout(() => queuePrint(ref.id), 300);
}
async function queueStart(id) {
  await db.collection('queue').doc(id).update({
    status: 'in-consultation',
    startedAt: firebase.firestore.FieldValue.serverTimestamp(),
    startedBy: CURRENT_USER.uid
  });
  toast('Started', 'success');
  renderView('queue');
}
async function queueDone(id) {
  await db.collection('queue').doc(id).update({
    status: 'done',
    doneAt: firebase.firestore.FieldValue.serverTimestamp(),
    doneBy: CURRENT_USER.uid
  });
  toast('Marked done', 'success');
  renderView('queue');
}
async function queueNoShow(id) {
  if (!confirm('Mark this patient as no-show?')) return;
  await db.collection('queue').doc(id).update({
    status: 'no-show',
    skippedAt: firebase.firestore.FieldValue.serverTimestamp(),
    skippedBy: CURRENT_USER.uid
  });
  toast('Marked no-show', 'info');
  renderView('queue');
}
async function queuePrint(id) {
  const doc = await db.collection('queue').doc(id).get();
  if (!doc.exists) return toast('Token not found', 'error');
  const t = doc.data();
  const p = CACHE.patients.find(x => x.id === t.patientId);
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Queue Token</h3>
      <div><button onclick="printElement('#printArea')" class="btn btn-primary text-sm">🖨 Print</button>
      <button onclick="closeModal()" class="btn btn-secondary text-sm">Close</button></div>
    </div>
    <div id="printArea" style="font-family:monospace;max-width:340px;margin:auto;text-align:center;padding:1rem;border:2px dashed #333">
      <img src="logo.png" alt="Logo" style="max-width:140px;margin-bottom:.4rem">
      <div style="font-size:12px"><b>StraightUpMedical</b></div>
      <div style="font-size:11px;color:#555">Queue Token</div>
      <hr>
      <div style="font-size:12px">Date: ${todayStr()}</div>
      <div style="font-size:12px">Time: ${fmtDate(t.createdAt)}</div>
      <hr>
      <div style="font-size:12px">Patient: <b>${esc(p ? patientName(p) : t.patientName || '—')}</b></div>
      ${p !== null && p !== void 0 && p.number ? `<div style="font-size:12px">No: ${esc(p.number)}</div>` : ''}
      <hr>
      <div style="font-size:11px">Your token</div>
      <div style="font-size:52px;font-weight:bold;margin:.3rem 0">T${String(t.tokenNumber || 0).padStart(3, '0')}</div>
      <hr>
      <div style="font-size:11px">Please wait for your number to be called.</div>
    </div>
  `, 'max-w-md');
}
function printQueueBoard() {
  const el = document.getElementById('mainContent');
  if (!el) return toast('Nothing to print', 'error');
  printElement(`
    <div style="font-family:system-ui;padding:2rem;max-width:800px;margin:auto">
      <div style="text-align:center;border-bottom:2px solid #333;padding-bottom:.5rem;margin-bottom:1rem">
      <img src="logo.png" alt="Logo" style="max-width:200px;max-height:100px;margin-bottom:.5rem">  
        <h1 style="margin:0;font-size:20px">StraightUpMedical</h1>
        <p style="margin:0;font-size:12px;color:#555">Queue Status — ${fmtDate(new Date())}</p>
      </div>
      ${el.innerHTML}
    </div>
  `);
}
// ============================================================
// PRESCRIPTION TEMPLATES
// ============================================================
async function manageRxTemplates() {
  const snap = await db.collection('rxTemplates').orderBy('name').get();
  const items = snap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Prescription Templates</h3>
      <button onclick="closeModal()" class="btn btn-secondary">Close</button>
    </div>
    <p class="text-xs text-gray-500 mb-3">Templates let doctors quickly fill in common prescriptions (e.g. "Malaria adult"). Save templates from the prescription form, or add them from common Kenyan clinic protocols.</p>

    <div class="mb-3">
      <button onclick="seedCommonTemplates()" class="btn btn-secondary text-sm">📥 Load 8 common templates</button>
      <button onclick="newEmptyTemplateModal()" class="btn btn-secondary text-sm">+ New Blank Template</button>
    </div>

    ${items.length ? `<table><thead><tr>
      <th>Name</th><th>Drugs</th><th>Notes</th><th></th>
    </tr></thead><tbody>
      ${items.map(t => `<tr>
        <td><b>${esc(t.name)}</b></td>
        <td class="text-xs text-gray-600">${esc((t.items || []).map(i => `${i.name} x${i.qty}`).join(', '))}</td>
        <td class="text-xs text-gray-500">${esc((t.notes || '').slice(0, 50))}</td>
        <td class="whitespace-nowrap">
          <button onclick="closeModal();pharmPrescribeModal(null,'${t.id}')" class="text-blue-600 text-sm">Use</button>
          <button onclick="editTemplateModal('${t.id}')" class="text-blue-600 text-sm ml-2">Edit</button>
          <button onclick="delRxTemplate('${t.id}')" class="text-red-600 text-sm ml-2">Delete</button>
        </td>
      </tr>`).join('')}
    </tbody></table>` : '<p class="text-gray-400">No templates yet.</p>'}
  `, 'max-w-3xl');
}
async function delRxTemplate(id) {
  if (!confirm('Delete this template?')) return;
  await db.collection('rxTemplates').doc(id).delete();
  await loadCache();
  toast('Deleted', 'success');
  manageRxTemplates();
}
async function saveAsTemplateModal() {
  // Read current form items
  const rows = [...document.querySelectorAll('#pp_items > div')];
  const items = rows.map(r => {
    const sel = r.querySelector('.rx-drug');
    const nameInp = r.querySelector('.rx-drug-name');
    const qty = parseInt(r.querySelector('.rx-qty').value) || 0;
    const sig = r.querySelector('.rx-sig').value.trim();
    let name = '',
      drugId = null;
    if (sel) {
      const opt = sel.options[sel.selectedIndex];
      if (!opt || !opt.value) return null;
      name = opt.dataset.name;
      drugId = opt.value;
    } else {
      name = ((nameInp === null || nameInp === void 0 ? void 0 : nameInp.value) || '').trim();
      if (!name) return null;
    }
    return {
      drugId,
      name,
      qty,
      sig
    };
  }).filter(Boolean);
  if (!items.length) return toast('Add at least one drug first', 'error');
  const notes = document.getElementById('pp_notes').value.trim();
  const name = prompt('Template name (e.g. "Malaria adult", "URTI child"):');
  if (!name) return;
  await db.collection('rxTemplates').add({
    name,
    items,
    notes,
    createdBy: CURRENT_USER.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  await loadCache();
  toast('Template saved: ' + name, 'success');
}
async function editTemplateModal(id) {
  const doc = await db.collection('rxTemplates').doc(id).get();
  if (!doc.exists) return toast('Not found', 'error');
  const t = doc.data();
  openModal(`
    <h3 class="text-xl font-bold mb-3">Edit Template</h3>
    <div class="mb-3">
      <label class="label">Template name</label>
      <input id="tmpl_name" class="input" value="${esc(t.name)}">
    </div>
    <div class="mb-3">
      <label class="label">Notes</label>
      <textarea id="tmpl_notes" class="input" rows="2">${esc(t.notes || '')}</textarea>
    </div>
    <div class="mb-2"><label class="label">Drugs</label></div>
    <div id="tmpl_items" class="space-y-2 mb-3"></div>
    <button onclick="addTmplItem()" class="btn btn-secondary text-sm mb-3">+ Add Drug</button>
    <div class="flex justify-end gap-2">
      <button onclick="manageRxTemplates()" class="btn btn-secondary">Back</button>
      <button onclick="saveTemplateEdit('${id}')" class="btn btn-primary">Save</button>
    </div>
  `, 'max-w-2xl');
  (t.items || []).forEach(it => addTmplItem(it));
  if (!(t.items || []).length) addTmplItem();
}
function addTmplItem(preset) {
  const wrap = document.getElementById('tmpl_items');
  const id = 'ti_' + Date.now() + Math.random().toString(36).slice(2, 6);
  const drugs = CACHE.drugs;
  const preDrugId = (preset === null || preset === void 0 ? void 0 : preset.drugId) || '';
  const preQty = (preset === null || preset === void 0 ? void 0 : preset.qty) || 1;
  const preSig = (preset === null || preset === void 0 ? void 0 : preset.sig) || '';
  wrap.appendChild(el(`<div class="grid grid-cols-12 gap-2 items-end" id="${id}">
    <div class="col-span-6">
      <select class="input tmpl-drug">
        <option value="">— Select drug —</option>
        ${drugs.map(d => `<option value="${d.id}" data-name="${esc(d.name)}" ${preDrugId === d.id ? 'selected' : ''}>${esc(d.name)} ${d.strength ? '· ' + esc(d.strength) : ''}</option>`).join('')}
      </select>
    </div>
    <div class="col-span-2"><input type="number" class="input tmpl-qty" value="${preQty}" min="1" placeholder="Qty"></div>
    <div class="col-span-3"><input class="input tmpl-sig" placeholder="Dosage" value="${esc(preSig)}"></div>
    <div class="col-span-1"><button onclick="document.getElementById('${id}').remove()" class="btn btn-danger w-full">×</button></div>
  </div>`));
}
async function saveTemplateEdit(id) {
  const name = document.getElementById('tmpl_name').value.trim();
  if (!name) return toast('Name required', 'error');
  const rows = [...document.querySelectorAll('#tmpl_items > div')];
  const items = rows.map(r => {
    const sel = r.querySelector('.tmpl-drug');
    const qty = parseInt(r.querySelector('.tmpl-qty').value) || 0;
    const sig = r.querySelector('.tmpl-sig').value.trim();
    const opt = sel.options[sel.selectedIndex];
    if (!opt || !opt.value) return null;
    return {
      drugId: opt.value,
      name: opt.dataset.name,
      qty,
      sig
    };
  }).filter(Boolean);
  if (!items.length) return toast('Add at least one drug', 'error');
  await db.collection('rxTemplates').doc(id).update({
    name,
    notes: document.getElementById('tmpl_notes').value.trim(),
    items,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  await loadCache();
  toast('Template updated', 'success');
  manageRxTemplates();
}
async function newEmptyTemplateModal() {
  const name = prompt('New template name:');
  if (!name) return;
  const ref = await db.collection('rxTemplates').add({
    name,
    items: [],
    notes: '',
    createdBy: CURRENT_USER.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  await loadCache();
  editTemplateModal(ref.id);
}
async function seedCommonTemplates() {
  if (!CACHE.drugs.length) return toast('Drug catalog is empty — add drugs first', 'error');
  if (!confirm('Load 8 common Kenyan clinic templates? Existing templates with the same names will not be overwritten.')) return;

  // Match drug names loosely
  const findDrug = fragment => CACHE.drugs.find(d => d.name.toLowerCase().includes(fragment.toLowerCase()));
  const templates = [{
    name: 'Malaria adult',
    items: [{
      match: 'artemether',
      qty: 24,
      sig: '4 tabs at 0h, 8h, 24h, 36h, 48h, 60h'
    }, {
      match: 'paracetamol',
      qty: 20,
      sig: '1 tab TID x 5d'
    }],
    notes: 'Malaria confirmed. Encourage fluids. Return if fever persists >48h.'
  }, {
    name: 'Malaria child',
    items: [{
      match: 'artemether',
      qty: 6,
      sig: 'Weight-based: 1 tab at 0h, 8h, 24h, 36h, 48h, 60h (5-14kg)'
    }, {
      match: 'paracetamol',
      qty: 10,
      sig: '125mg/5ml — 5ml QID x 3d'
    }],
    notes: 'Pediatric malaria. Dose by weight.'
  }, {
    name: 'URTI adult',
    items: [{
      match: 'paracetamol',
      qty: 20,
      sig: '1 tab TID x 5d'
    }, {
      match: 'cetirizine',
      qty: 10,
      sig: '1 tab nocte x 5d'
    }],
    notes: 'Upper respiratory tract infection. Steam inhalation. Return if no improvement in 3d.'
  }, {
    name: 'URTI child',
    items: [{
      match: 'paracetamol',
      qty: 10,
      sig: '125mg/5ml — dose by weight'
    }, {
      match: 'cetirizine',
      qty: 5,
      sig: '2.5mg nocte x 5d'
    }],
    notes: 'Pediatric URTI.'
  }, {
    name: 'UTI adult',
    items: [{
      match: 'ciprofloxacin',
      qty: 14,
      sig: '1 tab BD x 7d'
    }, {
      match: 'paracetamol',
      qty: 20,
      sig: '1 tab TID'
    }],
    notes: 'Urinary tract infection. Increase water intake. Return if no improvement in 48h.'
  }, {
    name: 'Gastroenteritis',
    items: [{
      match: 'ors',
      qty: 4,
      sig: '1 sachet in 1L water — sip frequently'
    }, {
      match: 'metronidazole',
      qty: 15,
      sig: '1 tab TID x 5d'
    }],
    notes: 'Rehydrate. Avoid dairy. Return if blood in stool or severe dehydration.'
  }, {
    name: 'Pneumonia adult',
    items: [{
      match: 'amoxicillin',
      qty: 21,
      sig: '1 cap TID x 7d'
    }, {
      match: 'paracetamol',
      qty: 20,
      sig: '1 tab TID PRN'
    }],
    notes: 'Community-acquired pneumonia. Return if short of breath.'
  }, {
    name: 'Hypertension starter',
    items: [{
      match: 'amlodipine',
      qty: 30,
      sig: '1 tab OD'
    }],
    notes: 'Start 5mg OD. Review BP in 2 weeks. Advise low-salt diet.'
  }];
  let created = 0,
    skipped = 0;
  const existing = await db.collection('rxTemplates').get();
  const existingNames = new Set(existing.docs.map(d => d.data().name));
  for (const t of templates) {
    if (existingNames.has(t.name)) {
      skipped++;
      continue;
    }
    const items = t.items.map(i => {
      const d = findDrug(i.match);
      return d ? {
        drugId: d.id,
        name: d.name,
        qty: i.qty,
        sig: i.sig
      } : null;
    }).filter(Boolean);
    if (!items.length) {
      skipped++;
      continue;
    }
    await db.collection('rxTemplates').add({
      name: t.name,
      items,
      notes: t.notes,
      createdBy: CURRENT_USER.uid,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    created++;
  }
  await loadCache();
  toast(`${created} templates created, ${skipped} skipped`, 'success');
  manageRxTemplates();
}
// ============================================================
// DRUG INTERACTION DATABASE
// ============================================================
async function seedDrugInteractions() {
  if (!confirm('Load ~30 common drug interactions? Existing interactions will not be overwritten.')) return;
  const list = [
  // === SEVERE ===
  {
    a: 'warfarin',
    b: 'aspirin',
    severity: 'severe',
    effect: 'Increased bleeding risk (additive antiplatelet + anticoagulant effect).'
  }, {
    a: 'warfarin',
    b: 'ibuprofen',
    severity: 'severe',
    effect: 'Severe GI bleeding risk. Avoid NSAIDs with warfarin.'
  }, {
    a: 'warfarin',
    b: 'diclofenac',
    severity: 'severe',
    effect: 'Severe GI bleeding risk. Use paracetamol instead.'
  }, {
    a: 'warfarin',
    b: 'clarithromycin',
    severity: 'severe',
    effect: 'Marked INR rise — risk of hemorrhage. Use azithromycin instead.'
  }, {
    a: 'simvastatin',
    b: 'clarithromycin',
    severity: 'severe',
    effect: 'Rhabdomyolysis risk. Hold statin during macrolide course.'
  }, {
    a: 'simvastatin',
    b: 'itraconazole',
    severity: 'severe',
    effect: 'Rhabdomyolysis risk. Avoid combination.'
  }, {
    a: 'metronidazole',
    b: 'alcohol',
    severity: 'severe',
    effect: 'Disulfiram-like reaction. Avoid alcohol during and 48h after.'
  }, {
    a: 'ciprofloxacin',
    b: 'tizanidine',
    severity: 'severe',
    effect: 'Hypotension, sedation. Contraindicated.'
  }, {
    a: 'tramadol',
    b: 'fluoxetine',
    severity: 'severe',
    effect: 'Serotonin syndrome risk.'
  }, {
    a: 'tramadol',
    b: 'sertraline',
    severity: 'severe',
    effect: 'Serotonin syndrome risk.'
  }, {
    a: 'methotrexate',
    b: 'ibuprofen',
    severity: 'severe',
    effect: 'Reduced MTX clearance — bone marrow suppression.'
  }, {
    a: 'clopidogrel',
    b: 'omeprazole',
    severity: 'severe',
    effect: 'Reduced clopidogrel activation. Use pantoprazole.'
  },
  // === MODERATE ===
  {
    a: 'warfarin',
    b: 'ciprofloxacin',
    severity: 'moderate',
    effect: 'INR may rise. Monitor INR closely.'
  }, {
    a: 'warfarin',
    b: 'metronidazole',
    severity: 'moderate',
    effect: 'INR rise. Monitor.'
  }, {
    a: 'metformin',
    b: 'furosemide',
    severity: 'moderate',
    effect: 'Lactic acidosis risk — monitor renal function.'
  }, {
    a: 'metformin',
    b: 'prednisolone',
    severity: 'moderate',
    effect: 'Loss of glycemic control. May need dose adjustment.'
  }, {
    a: 'amlodipine',
    b: 'simvastatin',
    severity: 'moderate',
    effect: 'Increased statin exposure. Limit simvastatin to 20mg.'
  }, {
    a: 'captopril',
    b: 'spironolactone',
    severity: 'moderate',
    effect: 'Hyperkalemia risk. Monitor K+.'
  }, {
    a: 'losartan',
    b: 'spironolactone',
    severity: 'moderate',
    effect: 'Hyperkalemia risk. Monitor K+.'
  }, {
    a: 'atenolol',
    b: 'verapamil',
    severity: 'moderate',
    effect: 'Bradycardia, heart block. Monitor HR.'
  }, {
    a: 'digoxin',
    b: 'furosemide',
    severity: 'moderate',
    effect: 'Hypokalemia increases digoxin toxicity. Monitor K+.'
  }, {
    a: 'amoxicillin',
    b: 'methotrexate',
    severity: 'moderate',
    effect: 'Increased MTX toxicity. Monitor FBC.'
  }, {
    a: 'ciprofloxacin',
    b: 'antacid',
    severity: 'moderate',
    effect: 'Reduced ciprofloxacin absorption. Separate by 2h.'
  }, {
    a: 'tetracycline',
    b: 'antacid',
    severity: 'moderate',
    effect: 'Reduced absorption. Separate doses by 2h.'
  }, {
    a: 'doxycycline',
    b: 'antacid',
    severity: 'moderate',
    effect: 'Reduced absorption. Separate doses.'
  }, {
    a: 'ketoconazole',
    b: 'omeprazole',
    severity: 'moderate',
    effect: 'Reduced antifungal absorption. Take with acidic drink.'
  }, {
    a: 'prednisolone',
    b: 'ibuprofen',
    severity: 'moderate',
    effect: 'Increased GI ulceration risk. Consider PPI cover.'
  }, {
    a: 'prednisolone',
    b: 'diclofenac',
    severity: 'moderate',
    effect: 'Increased GI ulceration risk. Consider PPI cover.'
  }, {
    a: 'carbamazepine',
    b: 'oral contraceptive',
    severity: 'moderate',
    effect: 'Reduced contraceptive efficacy. Use backup method.'
  }, {
    a: 'phenytoin',
    b: 'oral contraceptive',
    severity: 'moderate',
    effect: 'Reduced contraceptive efficacy.'
  }, {
    a: 'rifampicin',
    b: 'oral contraceptive',
    severity: 'moderate',
    effect: 'Reduced contraceptive efficacy.'
  }, {
    a: 'ciprofloxacin',
    b: 'theophylline',
    severity: 'moderate',
    effect: 'Theophylline toxicity risk. Monitor levels.'
  }, {
    a: 'metoclopramide',
    b: 'levodopa',
    severity: 'moderate',
    effect: 'Reduced levodopa effect. Avoid if possible.'
  },
  // === MILD ===
  {
    a: 'paracetamol',
    b: 'warfarin',
    severity: 'mild',
    effect: 'Regular high-dose paracetamol may raise INR. Occasional use is fine.'
  }, {
    a: 'aspirin',
    b: 'ibuprofen',
    severity: 'mild',
    effect: 'Ibuprofen may block aspirin cardioprotective effect. Separate doses.'
  }, {
    a: 'cetirizine',
    b: 'alcohol',
    severity: 'mild',
    effect: 'Increased drowsiness. Advise caution.'
  }, {
    a: 'chlorpheniramine',
    b: 'alcohol',
    severity: 'mild',
    effect: 'Increased drowsiness.'
  }, {
    a: 'omeprazole',
    b: 'iron',
    severity: 'mild',
    effect: 'Reduced iron absorption. Separate doses by 2h.'
  }, {
    a: 'calcium',
    b: 'iron',
    severity: 'mild',
    effect: 'Reduced iron absorption. Separate doses.'
  }, {
    a: 'thyroxine',
    b: 'iron',
    severity: 'mild',
    effect: 'Reduced thyroxine absorption. Separate by 4h.'
  }, {
    a: 'thyroxine',
    b: 'calcium',
    severity: 'mild',
    effect: 'Reduced thyroxine absorption. Separate by 4h.'
  }];
  const snap = await db.collection('drugInteractions').get();
  const existing = new Set(snap.docs.map(d => {
    const x = d.data();
    return `${(x.a || '').toLowerCase()}|${(x.b || '').toLowerCase()}`;
  }));
  let created = 0,
    skipped = 0;
  const batch = db.batch();
  for (const it of list) {
    const key1 = `${it.a.toLowerCase()}|${it.b.toLowerCase()}`;
    const key2 = `${it.b.toLowerCase()}|${it.a.toLowerCase()}`;
    if (existing.has(key1) || existing.has(key2)) {
      skipped++;
      continue;
    }
    batch.set(db.collection('drugInteractions').doc(), {
      a: it.a.toLowerCase(),
      b: it.b.toLowerCase(),
      severity: it.severity,
      effect: it.effect,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    created++;
  }
  await batch.commit();
  await loadCache();
  toast(`${created} interactions loaded, ${skipped} skipped`, 'success');
}
// ============================================================
// INTERACTION CHECK
// ============================================================
function checkInteractions(drugNames) {
  // drugNames: array of strings like ['Warfarin 5mg', 'Aspirin 75mg']
  if (!CACHE.drugInteractions || !drugNames.length) return [];

  // Normalize: lowercase, strip strength/dosage, extract first word
  const normalize = n => n.toLowerCase().trim().split(/[ ,()]+/)[0];
  const names = drugNames.map(normalize);
  const found = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = names[i];
      const b = names[j];
      for (const it of CACHE.drugInteractions) {
        const ia = it.a,
          ib = it.b;
        if (ia === a && ib === b || ia === b && ib === a) {
          found.push({
            drugA: drugNames[i],
            drugB: drugNames[j],
            severity: it.severity,
            effect: it.effect
          });
          break;
        }
      }
    }
  }
  return found;
}
function renderInteractionWarnings(warnings, containerId) {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (!warnings.length) {
    el.innerHTML = '';
    return;
  }
  const styleFor = sev => {
    if (sev === 'severe') return {
      bg: 'bg-red-50 border-red-300',
      text: 'text-red-800',
      icon: '⛔',
      label: 'SEVERE'
    };
    if (sev === 'moderate') return {
      bg: 'bg-orange-50 border-orange-300',
      text: 'text-orange-800',
      icon: '⚠️',
      label: 'MODERATE'
    };
    return {
      bg: 'bg-yellow-50 border-yellow-300',
      text: 'text-yellow-800',
      icon: 'ℹ️',
      label: 'MILD'
    };
  };
  el.innerHTML = `
    <div class="border rounded p-3 mb-3 ${warnings.some(w => w.severity === 'severe') ? 'bg-red-50 border-red-300' : 'bg-orange-50 border-orange-300'}">
      <div class="font-bold mb-2 ${warnings.some(w => w.severity === 'severe') ? 'text-red-800' : 'text-orange-800'}">
        ⚠️ Drug interaction warnings (${warnings.length})
      </div>
      ${warnings.map(w => {
    const s = styleFor(w.severity);
    return `<div class="mb-2 pl-3 border-l-4 border-${w.severity === 'severe' ? 'red' : w.severity === 'moderate' ? 'orange' : 'yellow'}-500">
          <div class="text-sm ${s.text}">
            <b>${s.icon} ${s.label}</b>: <b>${esc(w.drugA)}</b> + <b>${esc(w.drugB)}</b>
          </div>
          <div class="text-xs ${s.text} ml-5">${esc(w.effect)}</div>
        </div>`;
  }).join('')}
    </div>
  `;
}
// ============================================================
// DRUG BATCH / EXPIRY HELPERS
// ============================================================
function todayStr2() {
  return new Date().toISOString().slice(0, 10);
}
function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(dateStr);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = (target - today) / 86400000;
  return Math.floor(diff);
}
function getBatchStatus(batch) {
  if (!batch.expiry) return {
    status: 'unknown',
    label: 'No expiry',
    color: 'bg-gray-100 text-gray-700'
  };
  const days = daysUntil(batch.expiry);
  if (days < 0) return {
    status: 'expired',
    label: `Expired ${-days}d ago`,
    color: 'bg-red-100 text-red-700',
    days
  };
  if (days <= 30) return {
    status: 'urgent',
    label: `${days}d left`,
    color: 'bg-orange-100 text-orange-800',
    days
  };
  if (days <= 90) return {
    status: 'soon',
    label: `${days}d left`,
    color: 'bg-yellow-100 text-yellow-800',
    days
  };
  return {
    status: 'ok',
    label: `${days}d left`,
    color: 'bg-green-100 text-green-700',
    days
  };
}
function computeStock(drug) {
  if (!drug.batches || !drug.batches.length) return drug.stock || 0;
  return drug.batches.filter(b => !b.expiry || new Date(b.expiry) >= new Date(todayStr2())).reduce((s, b) => s + (b.qty || 0), 0);
}
function totalStockIncludingExpired(drug) {
  if (!drug.batches || !drug.batches.length) return drug.stock || 0;
  return drug.batches.reduce((s, b) => s + (b.qty || 0), 0);
}
// ============================================================
// BATCH MANAGEMENT SCREEN
// ============================================================
async function manageDrugBatches(drugId) {
  const doc = await db.collection('drugs').doc(drugId).get();
  if (!doc.exists) return toast('Drug not found', 'error');
  const drug = {
      id: drugId,
      ...doc.data()
    },
    batches = drug.batches || [];
  openModal(`
    <div class="flex justify-between mb-3"><div><h3 class="text-xl font-bold">${esc(drug.name)} ${drug.strength ? '· ' + esc(drug.strength) : ''}</h3><p class="text-sm text-gray-500">Batch stock is added through the recorded receipt form.</p></div><button onclick="closeModal();manageDrugCatalog()" class="btn btn-secondary">Back</button></div>
    <div class="bg-blue-50 border border-blue-200 p-3 rounded mb-3 text-sm"><b>Available stock:</b> ${computeStock(drug)} · <b>Total including expired:</b> ${totalStockIncludingExpired(drug)}</div>
    <div class="mb-3"><button onclick="closeModal();receiveStockModal('medication','${drugId}')" class="btn btn-primary">+ Receive medication stock</button></div>
    ${batches.length ? `<div class="max-h-96 overflow-y-auto"><table><thead><tr><th>Batch</th><th>Qty</th><th>Expiry</th><th>Status</th><th>Supplier</th></tr></thead><tbody>
    ${batches.map(b => {
    const s = getBatchStatus(b);
    return `<tr><td><b>${esc(b.batch || '—')}</b></td><td>${Number(b.qty) || 0}</td><td>${esc(b.expiry || '—')}</td><td><span class="badge ${s.color}">${esc(s.label)}</span></td><td>${esc(b.supplier || '')}</td></tr>`;
  }).join('')}</tbody></table></div>` : '<p class="text-gray-400 text-center py-6">No batch details recorded.</p>'}
    <div class="flex justify-end mt-4"><button onclick="closeModal();manageDrugCatalog()" class="btn btn-secondary">Close</button></div>`, 'max-w-4xl');
}
async function addBatch() {
  return toast('Use Receive Stock to log each batch with supplier and receipt details.', 'error');
}
async function removeBatch(drugId, index) {
  const doc = await db.collection('drugs').doc(drugId).get();
  const drug = doc.data();
  const batches = (drug.batches || []).slice();
  if (index < 0 || index >= batches.length) return;
  const b = batches[index];
  if (!confirm(`Remove batch ${b.batch} (${b.qty} units, expires ${b.expiry})?`)) return;
  batches.splice(index, 1);
  await db.collection('drugs').doc(drugId).update({
    batches,
    stock: computeStock({
      ...drug,
      batches
    })
  });
  await loadCache();
  toast('Batch removed', 'success');
  manageDrugBatches(drugId);
}

// ============================================================
// EXPIRY ALERTS
// ============================================================
function getExpiryAlerts(drugs) {
  const expired = [];
  const urgent = []; // <= 30 days
  const soon = []; // 31-90 days
  drugs.forEach(d => {
    (d.batches || []).forEach(b => {
      const s = getBatchStatus(b);
      const entry = {
        drug: d,
        batch: b,
        status: s
      };
      if (s.status === 'expired') expired.push(entry);else if (s.status === 'urgent') urgent.push(entry);else if (s.status === 'soon') soon.push(entry);
    });
  });
  return {
    expired,
    urgent,
    soon
  };
}
// ============================================================
// CLINIC SUPPLIES
// ============================================================
function mayIssueSupplies() {
  return Boolean(CURRENT_USER && CURRENT_USER.role !== 'finance' && CURRENT_USER.role !== 'pending');
}
async function viewSupplies(c) {
  if (!mayIssueSupplies()) return toast('You do not have access to supplies', 'error');
  const [ss, is] = await Promise.all([db.collection('supplies').orderBy('name').get(), db.collection('supplyIssues').orderBy('createdAt', 'desc').limit(50).get()]);
  const items = ss.docs.map(d => ({
      id: d.id,
      ...d.data()
    })),
    issues = is.docs.map(d => ({
      id: d.id,
      ...d.data()
    })),
    canManage = ['admin', 'pharmacy'].includes(CURRENT_USER.role);
  c.innerHTML = `<div class="flex justify-between items-center mb-4 flex-wrap gap-2"><div><h2 class="text-2xl font-bold">Clinic Supplies</h2><p class="text-sm text-gray-500">Issue / use deducts stock and records who issued it.</p></div>${canManage ? '<button onclick="newSupplyModal()" class="btn btn-primary">+ Add Supply (zero stock)</button>' : ''}<button onclick="openStockRequestModal('supply')" class="btn btn-secondary">Request restock</button></div>
  <div class="card p-4 mb-4"><h3 class="font-semibold mb-2">Supply Stock (${items.length})</h3>${items.length ? `<div class="overflow-x-auto"><table><thead><tr><th>Supply</th><th>Unit</th><th>In stock</th><th>Reorder at</th><th>Action</th></tr></thead><tbody>${items.map(x => `<tr><td>${esc(x.name || '')}</td><td>${esc(x.unit || 'unit')}</td><td>${Number(x.stock || 0)}</td><td>${Number(x.reorder || 0)}</td><td class="flex gap-3"><button onclick="issueSupplyModal('${x.id}')" class="text-blue-700 text-sm">Issue / use</button>${canManage ? `<button onclick="receiveStockModal('supply','${x.id}')" class="text-teal-700 text-sm font-semibold">Receive</button><button onclick="editSupplyModal('${x.id}')" class="text-gray-600 text-sm">Manage</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="text-gray-500">No supply items have been added yet.</p>'}</div>
  <div class="card p-4"><h3 class="font-semibold mb-2">Recent Supply Issues</h3>${issues.length ? `<div class="overflow-x-auto"><table><thead><tr><th>Date</th><th>Supply</th><th>Qty</th><th>Patient</th><th>Purpose</th><th>Issued by</th></tr></thead><tbody>${issues.map(x => `<tr><td>${fmtDate(x.createdAt)}</td><td>${esc(x.supplyName || '')}</td><td>${Number(x.quantity || 0)} ${esc(x.unit || '')}</td><td>${esc(x.patientName || '—')}</td><td>${esc(x.purpose || '—')}</td><td>${esc(x.issuedByName || '—')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="text-gray-500">No supplies have been issued yet.</p>'}</div>`;
}
function newSupplyModal() {
  if (!['admin', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only admin or pharmacy can add supplies', 'error');
  openModal(`<h3 class="text-xl font-bold mb-3">Add Supply</h3><p class="text-sm text-gray-500 mb-3">New supplies start at zero. Log each delivery using Receive.</p><div class="grid grid-cols-2 gap-3"><label class="label col-span-2">Supply name *<input id="supply_name" class="input" maxlength="120"></label><label class="label">Unit<input id="supply_unit" class="input" maxlength="30" value="piece"></label><label class="label">Reorder level<input id="supply_reorder" class="input" type="number" min="0" step="1" value="0"></label></div><div class="flex justify-end gap-2 mt-4"><button onclick="closeModal()" class="btn btn-secondary">Cancel</button><button onclick="saveNewSupply()" class="btn btn-primary">Save supply</button></div>`, 'max-w-xl');
}
async function saveNewSupply() {
  var _document$getElementB5, _document$getElementB6, _document$getElementB7;
  if (!['admin', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only admin or pharmacy can add supplies', 'error');
  const name = ((_document$getElementB5 = document.getElementById('supply_name')) === null || _document$getElementB5 === void 0 ? void 0 : _document$getElementB5.value.trim()) || '',
    unit = ((_document$getElementB6 = document.getElementById('supply_unit')) === null || _document$getElementB6 === void 0 ? void 0 : _document$getElementB6.value.trim()) || 'piece',
    reorder = Number((_document$getElementB7 = document.getElementById('supply_reorder')) === null || _document$getElementB7 === void 0 ? void 0 : _document$getElementB7.value);
  if (!name) return toast('Enter a supply name', 'error');
  if (!Number.isInteger(reorder) || reorder < 0) return toast('Reorder level must be a whole number at least zero', 'error');
  try {
    await db.collection('supplies').add({
      name,
      unit,
      stock: 0,
      reorder,
      createdBy: CURRENT_USER.uid,
      createdByName: CURRENT_USER.name || CURRENT_USER.fullName || CURRENT_USER.displayName || CURRENT_USER.email || '',
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      updatedBy: CURRENT_USER.uid,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    closeModal();
    toast('Supply added with zero stock', 'success');
    renderView('supplies');
  } catch (e) {
    console.error('Supply creation failed:', e);
    toast('Could not save supply. Check your access and connection.', 'error');
  }
}
async function editSupplyModal(id) {
  if (!['admin', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only admin or pharmacy can manage supplies', 'error');
  const d = await db.collection('supplies').doc(id).get();
  if (!d.exists) return toast('Supply not found', 'error');
  const x = d.data();
  openModal(`<h3 class="text-xl font-bold mb-3">Manage Supply</h3><div class="grid grid-cols-2 gap-3"><label class="label col-span-2">Supply name *<input id="supply_name" class="input" maxlength="120" value="${esc(x.name || '')}"></label><label class="label">Unit<input id="supply_unit" class="input" maxlength="30" value="${esc(x.unit || 'piece')}"></label><label class="label">Current stock<input class="input bg-gray-100" value="${Number(x.stock || 0)}" disabled></label><label class="label">Reorder level<input id="supply_reorder" class="input" type="number" min="0" step="1" value="${Number(x.reorder || 0)}"></label></div><p class="text-xs text-gray-500 mt-2">Use Receive or Issue / use to change stock.</p><div class="flex justify-end gap-2 mt-4"><button onclick="closeModal()" class="btn btn-secondary">Cancel</button><button onclick="saveSupplyDetails('${id}')" class="btn btn-primary">Save changes</button></div>`, 'max-w-xl');
}
async function saveSupplyDetails(id) {
  var _document$getElementB8, _document$getElementB9, _document$getElementB0;
  if (!['admin', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only admin or pharmacy can manage supplies', 'error');
  const name = ((_document$getElementB8 = document.getElementById('supply_name')) === null || _document$getElementB8 === void 0 ? void 0 : _document$getElementB8.value.trim()) || '',
    unit = ((_document$getElementB9 = document.getElementById('supply_unit')) === null || _document$getElementB9 === void 0 ? void 0 : _document$getElementB9.value.trim()) || 'piece',
    reorder = Number((_document$getElementB0 = document.getElementById('supply_reorder')) === null || _document$getElementB0 === void 0 ? void 0 : _document$getElementB0.value);
  if (!name) return toast('Enter a supply name', 'error');
  if (!Number.isInteger(reorder) || reorder < 0) return toast('Reorder level must be a whole number at least zero', 'error');
  try {
    await db.collection('supplies').doc(id).update({
      name,
      unit,
      reorder,
      updatedBy: CURRENT_USER.uid,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    closeModal();
    toast('Supply details updated', 'success');
    renderView('supplies');
  } catch (e) {
    console.error('Supply update failed:', e);
    toast('Could not update supply. Check your access and connection.', 'error');
  }
}
function readClinicFileData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the receipt.'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
}
async function prepareClinicReceiptImage(file, maxBytes) {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const photo = new Image();
      photo.onload = () => resolve(photo);
      photo.onerror = () => reject(new Error('This photo could not be opened. Export it as JPG or PNG and try again.'));
      photo.src = url;
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('The receipt image is empty.');
    const canvas = document.createElement('canvas');
    let edge = Math.min(2200, Math.max(image.naturalWidth, image.naturalHeight));
    const originalEdge = Math.max(image.naturalWidth, image.naturalHeight);
    while (edge >= Math.min(900, originalEdge)) {
      const scale = edge / originalEdge;
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not prepare the receipt image.');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.9, 0.82, 0.74, 0.66]) {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob && blob.size <= maxBytes) {
          return {
            name: (file.name || 'receipt').replace(/\.[^.]*$/, '') + '.jpg',
            dataUrl: await readClinicFileData(blob)
          };
        }
      }
      if (edge === Math.min(900, originalEdge)) break;
      edge = Math.max(Math.min(900, originalEdge), Math.round(edge * 0.8));
    }
    throw new Error('The receipt photo is still too large. Crop it or upload a PDF under 500 KB.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
async function fileToReceiptData(file) {
  if (!file) return {
    name: '',
    dataUrl: ''
  };
  const maxBytes = 500 * 1024;
  const type = String(file.type || '').toLowerCase();
  const name = String(file.name || '');
  const isPdf = type === 'application/pdf' || !type && /\.pdf$/i.test(name);
  const isImage = ['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'].includes(type) || !type && /\.(jpe?g|png|heic|heif)$/i.test(name);
  if (!isPdf && !isImage) throw new Error('Upload a PDF, JPG, PNG, or supported iPhone photo.');
  if (isPdf && file.size > maxBytes) throw new Error('PDF receipts must be 500 KB or smaller.');
  if (isImage && (file.size > maxBytes || /heic|heif/i.test(type + ' ' + name) || !type)) {
    return prepareClinicReceiptImage(file, maxBytes);
  }
  return {
    name,
    dataUrl: await readClinicFileData(file)
  };
}
async function receiveStockModal(type, id) {
  if (!['admin', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only admin or pharmacy can receive stock', 'error');
  if (!['medication', 'supply'].includes(type)) return;
  const collection = type === 'medication' ? 'drugs' : 'supplies',
    snap = await db.collection(collection).doc(id).get();
  if (!snap.exists) return toast('Stock item not found', 'error');
  const x = snap.data(),
    med = type === 'medication',
    canEnterCost = (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) === 'admin';
  openModal(`<h3 class="text-xl font-bold mb-1">Receive ${med ? 'Medication' : 'Supply'} Stock</h3><p class="text-sm text-gray-600 mb-3">${esc(x.name || '')}${x.strength ? ' · ' + esc(x.strength) : ''} · In stock: <b>${med ? computeStock(x) : Number(x.stock || 0)}</b></p>
 <div class="grid grid-cols-2 gap-3"><label class="label">Quantity received *<input id="receive_qty" class="input" type="number" min="1" step="1" value="1"></label><label class="label">Unit cost (KES)<input id="receive_cost" class="input" type="number" min="0" step="0.01" value="0" ${canEnterCost ? '' : 'disabled'}>${canEnterCost ? '' : '<small class="block text-xs text-gray-500">Admin or Finance enters purchase costs in Stock Receipts.</small>'}</label>
 <label class="label">Supplier<input id="receive_supplier" class="input" maxlength="150"></label><label class="label">Invoice / receipt reference<input id="receive_ref" class="input" maxlength="100"></label>
 ${med ? `<label class="label">Batch number<input id="receive_batch" class="input" maxlength="80"></label><label class="label">Expiry date<input id="receive_expiry" class="input" type="date"></label>` : ''}
 <label class="label col-span-2">Supplier receipt / invoice ${med ? '*' : '(optional)'}<input id="receive_file" class="input" type="file" accept=".pdf,.jpg,.jpeg,.png,.heic,.heif,application/pdf,image/jpeg,image/png,image/heic,image/heif" ${med ? 'required' : ''}><small class="block text-xs text-gray-500">PDF up to 500 KB, or a photo. Large photos are resized to fit.</small></label></div>
 <div class="flex justify-end gap-2 mt-4"><button onclick="closeModal()" class="btn btn-secondary">Cancel</button><button onclick="saveStockReceipt('${type}','${id}')" class="btn btn-primary">Save receipt and add stock</button></div>`, 'max-w-2xl');
}
async function saveStockReceipt(type, id) {
  var _document$getElementB1, _document$getElementB10, _document$getElementB11, _document$getElementB12, _document$getElementB13, _document$getElementB14, _document$getElementB15;
  if (!['admin', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only admin or pharmacy can receive stock', 'error');
  const qty = Number((_document$getElementB1 = document.getElementById('receive_qty')) === null || _document$getElementB1 === void 0 ? void 0 : _document$getElementB1.value),
    cost = (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) === 'admin' ? Number((_document$getElementB10 = document.getElementById('receive_cost')) === null || _document$getElementB10 === void 0 ? void 0 : _document$getElementB10.value) : 0,
    supplier = ((_document$getElementB11 = document.getElementById('receive_supplier')) === null || _document$getElementB11 === void 0 ? void 0 : _document$getElementB11.value.trim()) || '',
    reference = ((_document$getElementB12 = document.getElementById('receive_ref')) === null || _document$getElementB12 === void 0 ? void 0 : _document$getElementB12.value.trim()) || '',
    batch = ((_document$getElementB13 = document.getElementById('receive_batch')) === null || _document$getElementB13 === void 0 ? void 0 : _document$getElementB13.value.trim()) || '',
    expiry = ((_document$getElementB14 = document.getElementById('receive_expiry')) === null || _document$getElementB14 === void 0 ? void 0 : _document$getElementB14.value) || '',
    file = ((_document$getElementB15 = document.getElementById('receive_file')) === null || _document$getElementB15 === void 0 || (_document$getElementB15 = _document$getElementB15.files) === null || _document$getElementB15 === void 0 ? void 0 : _document$getElementB15[0]) || null;
  if (!Number.isInteger(qty) || qty <= 0 || !Number.isFinite(cost) || cost < 0) return toast('Enter a whole quantity and valid unit cost', 'error');
  if (type === 'medication' && Boolean(batch) !== Boolean(expiry)) return toast('Enter both batch number and expiry, or leave both blank.', 'error');
  if (type === 'medication' && !file) return toast('Upload the medication supplier receipt or invoice.', 'error');
  try {
    const attach = await fileToReceiptData(file),
      collection = type === 'medication' ? 'drugs' : 'supplies',
      itemRef = db.collection(collection).doc(id),
      receiptRef = db.collection('stockReceipts').doc(),
      stamp = firebase.firestore.FieldValue.serverTimestamp(),
      recorder = CURRENT_USER.name || CURRENT_USER.fullName || CURRENT_USER.displayName || CURRENT_USER.email || '';
    await db.runTransaction(async tx => {
      const snap = await tx.get(itemRef);
      if (!snap.exists) throw new Error('Stock item no longer exists.');
      const item = snap.data();
      const update = {
        updatedBy: CURRENT_USER.uid,
        updatedByName: recorder,
        updatedAt: stamp,
        lastReceiptId: receiptRef.id
      };
      if (type === 'medication' && (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) === 'admin') update.buyingPrice = cost;
      if (type === 'supply') update.stock = (Number(item.stock) || 0) + qty;else if (item.batches && item.batches.length) {
        const batches = item.batches.map(b => ({
          ...b
        }));
        batches.push({
          batch: batch || 'Unnumbered',
          expiry,
          qty,
          supplier,
          addedAt: new Date().toISOString(),
          addedBy: CURRENT_USER.uid,
          receiptId: receiptRef.id
        });
        update.batches = batches;
        update.stock = computeStock({
          ...item,
          batches
        });
      } else if (batch && expiry) {
        const batches = [],
          legacy = Number(item.stock) || 0;
        if (legacy > 0) batches.push({
          batch: 'Legacy balance',
          expiry: '',
          qty: legacy,
          supplier: '',
          addedBy: 'legacy'
        });
        batches.push({
          batch,
          expiry,
          qty,
          supplier,
          addedAt: new Date().toISOString(),
          addedBy: CURRENT_USER.uid,
          receiptId: receiptRef.id
        });
        update.batches = batches;
        update.stock = computeStock({
          ...item,
          batches
        });
      } else update.stock = (Number(item.stock) || 0) + qty;
      tx.update(itemRef, update);
      tx.set(receiptRef, {
        itemType: type,
        itemId: id,
        itemName: item.name || '',
        strength: item.strength || '',
        unit: item.unit || 'unit',
        quantity: qty,
        unitCost: cost,
        totalCost: qty * cost,
        supplier,
        reference,
        batch,
        expiry,
        receiptName: attach.name,
        receiptDataUrl: attach.dataUrl,
        recordedBy: CURRENT_USER.uid,
        recordedByName: recorder,
        recordedByRole: CURRENT_USER.role,
        stockItemCollection: collection,
        createdAt: stamp
      });
    });
    closeModal();
    toast('Receipt filed and stock added', 'success');
    renderView(type === 'medication' ? 'pharmacy' : 'supplies');
  } catch (e) {
    console.error('Stock receipt failed:', e);
    toast(e.message || 'Could not save receipt or stock. Check access and connection.', 'error');
  }
}
const RESTOCK_REQUEST_ROLES = ['admin', 'finance', 'doctor', 'nurse', 'lab', 'radiology', 'radio', 'pharmacy', 'reception', 'cashier', 'ortho', 'orthopedics'];
function canSubmitStockRequest() {
  return RESTOCK_REQUEST_ROLES.includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) && (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) !== 'finance';
}
function stockRequestStatusLabel(status) {
  return {
    pending: 'Pending',
    approved: 'Approved',
    ordered: 'Ordered',
    received: 'Received',
    declined: 'Declined'
  }[status] || 'Pending';
}
function stockRequestStatusClass(status) {
  return status === 'approved' ? 'bg-green-100 text-green-700' : status === 'ordered' ? 'bg-blue-100 text-blue-700' : status === 'received' ? 'bg-teal-100 text-teal-700' : status === 'declined' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700';
}
async function openStockRequestModal(type = 'medication', selectedId = '') {
  if (!canSubmitStockRequest()) return toast('Your role cannot submit stock requests', 'error');
  if (!['medication', 'supply'].includes(type)) return;
  const collection = type === 'medication' ? 'drugs' : 'supplies',
    snap = await db.collection(collection).orderBy('name').get(),
    items = snap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));
  if (!items.length) return toast('Add the stock item to the catalog first.', 'error');
  const options = items.map(x => '<option value="' + esc(x.id) + '" ' + (x.id === selectedId ? 'selected' : '') + '>' + esc(x.name || 'Unnamed') + (type === 'medication' && x.strength ? ' · ' + esc(x.strength) : '') + ' · in stock: ' + (type === 'medication' ? computeStock(x) : Number(x.stock || 0)) + '</option>').join(''),
    canSetEstimate = ['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role);
  openModal(`<h3 class="text-xl font-bold mb-1">Request ${type === 'medication' ? 'Medication' : 'Supply'} Restock</h3><p class="text-sm text-gray-600 mb-3">This request will appear in the Admin and Finance Restock Requests inbox. It will not change stock.</p>
 <div class="grid grid-cols-2 gap-3"><label class="label col-span-2">Item *<select id="stock_request_item" class="input">${options}</select></label>
 <label class="label">Quantity requested *<input id="stock_request_qty" class="input" type="number" min="1" step="1" value="1"></label>
 <label class="label">Estimated unit price (KES)<input id="stock_request_cost" class="input" type="number" min="0" step="0.01" value="0" ${canSetEstimate ? '' : 'disabled'}>${canSetEstimate ? '' : '<small class="block text-xs text-gray-500">Admin or Finance enters the price.</small>'}</label>
 <label class="label">Priority<select id="stock_request_priority" class="input"><option value="normal">Normal</option><option value="urgent">Urgent</option></select></label>
 <label class="label">Supplier / quote (optional)<input id="stock_request_supplier" class="input" maxlength="150" placeholder="Supplier name"></label>
 <label class="label col-span-2">Reason / notes<input id="stock_request_notes" class="input" maxlength="500" placeholder="Reason for request, quote details, or special requirements"></label></div>
 <p id="stock_request_total" class="text-sm font-semibold text-teal-800 mt-3">Estimated total: KES 0</p>
 <div class="flex justify-end gap-2 mt-4"><button onclick="closeModal()" class="btn btn-secondary">Cancel</button><button onclick="saveStockRequest('${type}')" class="btn btn-primary">Send request</button></div>`, 'max-w-2xl');
  const qty = document.getElementById('stock_request_qty'),
    cost = document.getElementById('stock_request_cost'),
    total = document.getElementById('stock_request_total');
  const updateTotal = () => {
    const sum = (Number(qty.value) || 0) * (Number(cost.value) || 0);
    total.textContent = 'Estimated total: KES ' + sum.toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  };
  qty.addEventListener('input', updateTotal);
  cost.addEventListener('input', updateTotal);
  updateTotal();
}
async function saveStockRequest(type) {
  var _document$getElementB16, _document$getElementB17, _document$getElementB18, _document$getElementB19, _document$getElementB20, _document$getElementB21;
  if (!canSubmitStockRequest()) return toast('Your role cannot submit stock requests', 'error');
  const itemId = ((_document$getElementB16 = document.getElementById('stock_request_item')) === null || _document$getElementB16 === void 0 ? void 0 : _document$getElementB16.value) || '',
    qty = Number((_document$getElementB17 = document.getElementById('stock_request_qty')) === null || _document$getElementB17 === void 0 ? void 0 : _document$getElementB17.value),
    unitCost = ['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) ? Number((_document$getElementB18 = document.getElementById('stock_request_cost')) === null || _document$getElementB18 === void 0 ? void 0 : _document$getElementB18.value) : 0,
    priority = ((_document$getElementB19 = document.getElementById('stock_request_priority')) === null || _document$getElementB19 === void 0 ? void 0 : _document$getElementB19.value) || 'normal',
    supplier = ((_document$getElementB20 = document.getElementById('stock_request_supplier')) === null || _document$getElementB20 === void 0 ? void 0 : _document$getElementB20.value.trim()) || '',
    notes = ((_document$getElementB21 = document.getElementById('stock_request_notes')) === null || _document$getElementB21 === void 0 ? void 0 : _document$getElementB21.value.trim()) || '';
  if (!['medication', 'supply'].includes(type) || !itemId || !Number.isInteger(qty) || qty < 1 || !Number.isFinite(unitCost) || unitCost < 0 || !['normal', 'urgent'].includes(priority)) return toast('Enter an item, whole quantity, and valid estimated unit price.', 'error');
  try {
    const collection = type === 'medication' ? 'drugs' : 'supplies',
      itemSnap = await db.collection(collection).doc(itemId).get();
    if (!itemSnap.exists) return toast('Stock item no longer exists.', 'error');
    const item = itemSnap.data(),
      requester = CURRENT_USER.name || CURRENT_USER.fullName || CURRENT_USER.displayName || CURRENT_USER.email || '';
    await db.collection('stockRequests').add({
      itemType: type,
      itemId,
      itemName: item.name || '',
      strength: item.strength || '',
      unit: item.unit || 'unit',
      currentStock: type === 'medication' ? computeStock(item) : Number(item.stock) || 0,
      requestedQuantity: qty,
      estimatedUnitCost: unitCost,
      estimatedTotal: qty * unitCost,
      supplier,
      priority,
      notes,
      status: 'pending',
      requestedBy: CURRENT_USER.uid,
      requestedByName: requester,
      requestedByRole: CURRENT_USER.role,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    closeModal();
    toast('Restock request sent to Admin and Finance.', 'success');
    renderView('stockRequests');
    refreshRestockRequestBadge();
  } catch (error) {
    console.error('Restock request could not be saved:', error);
    toast(error.message || 'Could not send the restock request. Check access and connection.', 'error');
  }
}
async function viewStockRequests(container) {
  const reviewers = ['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role);
  if (!canSubmitStockRequest() && !reviewers) return toast('You do not have access to restock requests', 'error');
  const query = reviewers ? db.collection('stockRequests').orderBy('createdAt', 'desc').limit(250) : db.collection('stockRequests').where('requestedBy', '==', CURRENT_USER.uid).limit(100);
  const snap = await query.get(),
    rows = snap.docs.map(d => ({
      id: d.id,
      ...d.data()
    })).sort((a, b) => {
      var _a$createdAt, _a$createdAt$toDate, _a$createdAt$toDate$g, _b$createdAt, _b$createdAt$toDate, _b$createdAt$toDate$g;
      const at = ((_a$createdAt = a.createdAt) === null || _a$createdAt === void 0 || (_a$createdAt$toDate = _a$createdAt.toDate) === null || _a$createdAt$toDate === void 0 || (_a$createdAt$toDate = _a$createdAt$toDate.call(_a$createdAt)) === null || _a$createdAt$toDate === void 0 || (_a$createdAt$toDate$g = _a$createdAt$toDate.getTime) === null || _a$createdAt$toDate$g === void 0 ? void 0 : _a$createdAt$toDate$g.call(_a$createdAt$toDate)) || 0,
        bt = ((_b$createdAt = b.createdAt) === null || _b$createdAt === void 0 || (_b$createdAt$toDate = _b$createdAt.toDate) === null || _b$createdAt$toDate === void 0 || (_b$createdAt$toDate = _b$createdAt$toDate.call(_b$createdAt)) === null || _b$createdAt$toDate === void 0 || (_b$createdAt$toDate$g = _b$createdAt$toDate.getTime) === null || _b$createdAt$toDate$g === void 0 ? void 0 : _b$createdAt$toDate$g.call(_b$createdAt$toDate)) || 0;
      return bt - at;
    }),
    pending = rows.filter(x => x.status === 'pending'),
    expected = rows.filter(x => x.status !== 'declined').reduce((sum, x) => {
      var _x$approvedTotal;
      return sum + (Number((_x$approvedTotal = x.approvedTotal) !== null && _x$approvedTotal !== void 0 ? _x$approvedTotal : x.estimatedTotal) || 0);
    }, 0);
  container.innerHTML = `<div class="flex justify-between items-center gap-3 flex-wrap mb-4"><div><h2 class="text-2xl font-bold">Restock Requests</h2><p class="text-sm text-gray-500">${reviewers ? 'Review incoming medicine and supply requests, quantities, and estimated purchase prices.' : 'Submit a restock request and follow its status. Requests are sent to Admin and Finance.'}</p></div>${canSubmitStockRequest() ? '<button onclick="openStockRequestModal()" class="btn btn-primary">+ New Restock Request</button>' : ''}</div>
 <div class="grid grid-cols-2 gap-3 mb-4"><div class="card p-3"><span class="text-xs text-gray-500">${reviewers ? 'Pending requests' : 'Your requests'}</span><div class="text-2xl font-bold">${reviewers ? pending.length : rows.length}</div></div><div class="card p-3"><span class="text-xs text-gray-500">Estimated purchase total</span><div class="text-xl font-bold">KES ${expected.toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}</div></div></div>
 <div class="card p-4"><h3 class="font-semibold mb-2">${reviewers ? 'Requests sent to Admin and Finance' : 'Your request history'}</h3>${rows.length ? `<div class="overflow-x-auto"><table><thead><tr><th>Date</th><th>Item</th><th>Available</th><th>Requested</th><th>Requested by</th><th>Estimated price</th><th>Approved price</th><th>Status</th><th>Action</th></tr></thead><tbody>${rows.map(x => `<tr><td>${fmtDate(x.createdAt)}</td><td><span class="badge ${x.itemType === 'medication' ? 'bg-blue-100 text-blue-700' : 'bg-green-100 text-green-700'}">${x.itemType === 'medication' ? 'Medication' : 'Supply'}</span><div>${esc(x.itemName || '')}${x.strength ? ' · ' + esc(x.strength) : ''}</div>${x.supplier ? '<small>Supplier: ' + esc(x.supplier) + '</small>' : ''}${x.notes ? '<small class="block">' + esc(x.notes) + '</small>' : ''}</td><td>${Number(x.currentStock) || 0} ${esc(x.unit || '')}</td><td>${Number(x.requestedQuantity) || 0} ${esc(x.unit || '')}${x.priority === 'urgent' ? '<div class="text-red-600 text-xs font-semibold">URGENT</div>' : ''}</td><td>${esc(x.requestedByName || '—')}<br><small>${esc(x.requestedByRole || '')}</small></td><td>KES ${Number(x.estimatedUnitCost || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })} / unit<br><small>Total: KES ${Number(x.estimatedTotal || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}</small></td><td>${x.approvedUnitCost != null ? 'KES ' + Number(x.approvedUnitCost).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }) + ' / unit' + (x.approvedTotal != null ? '<br><small>Total: KES ' + Number(x.approvedTotal).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }) + '</small>' : '') : '—'}</td><td><span class="badge ${stockRequestStatusClass(x.status)}">${stockRequestStatusLabel(x.status)}</span>${x.decisionNote ? '<small class="block mt-1">' + esc(x.decisionNote) + '</small>' : ''}</td><td>${reviewers ? '<button onclick="reviewStockRequest(\'' + x.id + '\')" class="text-teal-700 text-sm font-semibold">Review</button>' : '—'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="text-gray-500">No restock requests yet.</p>'}</div>`;
  if (reviewers) refreshRestockRequestBadge();
}
async function reviewStockRequest(id) {
  var _x$approvedUnitCost;
  if (!['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only Admin or Finance can review requests', 'error');
  const ref = db.collection('stockRequests').doc(id),
    snap = await ref.get();
  if (!snap.exists) return toast('Restock request not found.', 'error');
  const x = snap.data(),
    status = x.status || 'pending';
  openModal(`<h3 class="text-xl font-bold mb-3">Review Restock Request</h3><div class="card p-3 mb-3"><b>${esc(x.itemName || '')}</b>${x.strength ? ' · ' + esc(x.strength) : ''}<div class="text-sm text-gray-600 mt-1">Requested: ${Number(x.requestedQuantity) || 0} ${esc(x.unit || '')} · Estimated: KES ${Number(x.estimatedTotal || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}</div><div class="text-xs text-gray-500 mt-1">Submitted by ${esc(x.requestedByName || '—')} (${esc(x.requestedByRole || '')})</div></div>
 <div class="grid grid-cols-2 gap-3"><label class="label">Decision<select id="request_review_status" class="input">${['pending', 'approved', 'ordered', 'received', 'declined'].map(v => '<option value="' + v + '" ' + (status === v ? 'selected' : '') + '>' + stockRequestStatusLabel(v) + '</option>').join('')}</select></label>
 <label class="label">Approved quantity<input id="request_approved_qty" class="input" type="number" min="1" step="1" value="${Number(x.approvedQuantity || x.requestedQuantity) || 1}"></label>
 <label class="label">Approved unit price (KES)<input id="request_approved_cost" class="input" type="number" min="0" step="0.01" value="${Number((_x$approvedUnitCost = x.approvedUnitCost) !== null && _x$approvedUnitCost !== void 0 ? _x$approvedUnitCost : x.estimatedUnitCost) || 0}"></label>
 <label class="label col-span-2">Admin / Finance note<input id="request_decision_note" class="input" maxlength="500" value="${esc(x.decisionNote || '')}" placeholder="Supplier quote, approval details, or reason declined"></label></div>
 <p id="request_approved_total" class="text-sm font-semibold text-teal-800 mt-3"></p><div class="flex justify-end gap-2 mt-4"><button onclick="closeModal()" class="btn btn-secondary">Cancel</button><button onclick="saveStockRequestReview('${id}')" class="btn btn-primary">Save review</button></div>`, 'max-w-xl');
  const q = document.getElementById('request_approved_qty'),
    p = document.getElementById('request_approved_cost'),
    t = document.getElementById('request_approved_total'),
    calc = () => {
      t.textContent = 'Approved total: KES ' + ((Number(q.value) || 0) * (Number(p.value) || 0)).toLocaleString('en-KE', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });
    };
  q.addEventListener('input', calc);
  p.addEventListener('input', calc);
  calc();
}
async function saveStockRequestReview(id) {
  var _document$getElementB22, _document$getElementB23, _document$getElementB24, _document$getElementB25;
  if (!['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only Admin or Finance can review requests', 'error');
  const status = ((_document$getElementB22 = document.getElementById('request_review_status')) === null || _document$getElementB22 === void 0 ? void 0 : _document$getElementB22.value) || '',
    qty = Number((_document$getElementB23 = document.getElementById('request_approved_qty')) === null || _document$getElementB23 === void 0 ? void 0 : _document$getElementB23.value),
    unitCost = Number((_document$getElementB24 = document.getElementById('request_approved_cost')) === null || _document$getElementB24 === void 0 ? void 0 : _document$getElementB24.value),
    note = ((_document$getElementB25 = document.getElementById('request_decision_note')) === null || _document$getElementB25 === void 0 ? void 0 : _document$getElementB25.value.trim()) || '';
  if (!['pending', 'approved', 'ordered', 'received', 'declined'].includes(status) || !Number.isInteger(qty) || qty < 1 || !Number.isFinite(unitCost) || unitCost < 0) return toast('Enter a valid status, approved quantity, and price.', 'error');
  const reviewer = CURRENT_USER.name || CURRENT_USER.fullName || CURRENT_USER.displayName || CURRENT_USER.email || '';
  try {
    await db.collection('stockRequests').doc(id).update({
      status,
      approvedQuantity: qty,
      approvedUnitCost: unitCost,
      approvedTotal: qty * unitCost,
      decisionNote: note,
      reviewedBy: CURRENT_USER.uid,
      reviewedByName: reviewer,
      reviewedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    closeModal();
    toast('Restock request updated.', 'success');
    renderView('stockRequests');
    refreshRestockRequestBadge();
  } catch (error) {
    console.error('Restock request review failed:', error);
    toast(error.message || 'Could not update restock request. Check access and connection.', 'error');
  }
}
async function viewStockReceipts(container) {
  if (!['admin', 'finance', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('You do not have access to stock receipts', 'error');
  const canManagePrices = ['admin', 'finance'].includes(CURRENT_USER.role);
  const snap = await db.collection('stockReceipts').orderBy('createdAt', 'desc').get(),
    rows = snap.docs.map(d => ({
      id: d.id,
      ...d.data()
    })),
    total = rows.reduce((s, x) => s + (Number(x.totalCost) || 0), 0),
    meds = rows.filter(x => x.itemType === 'medication').length;
  container.innerHTML = `<div class="flex justify-between items-center gap-3 flex-wrap mb-4"><div><h2 class="text-2xl font-bold">Stock Receipts</h2><p class="text-sm text-gray-500">Incoming medicine and supplies, purchase costs, receipt files, and who recorded each delivery.</p></div><div class="flex gap-2 flex-wrap">${canManagePrices ? '<button onclick="manageDrugPrices()" class="btn btn-secondary">Medication Prices</button>' : ''}${['admin', 'pharmacy'].includes(CURRENT_USER.role) ? '<button onclick="manageDrugCatalog()" class="btn btn-secondary">Receive medication stock</button>' : ''}</div></div>
 <div class="grid grid-cols-2 gap-3 mb-4"><div class="card p-3"><span class="text-xs text-gray-500">Receipts</span><div class="text-2xl font-bold">${rows.length}</div></div><div class="card p-3"><span class="text-xs text-gray-500">Recorded purchase value</span><div class="text-2xl font-bold">KES ${total.toLocaleString()}</div></div></div>
 <div class="card p-4"><h3 class="font-semibold mb-2">All receipts · ${meds} medication receipts</h3>${rows.length ? `<div class="overflow-x-auto"><table><thead><tr><th>Date</th><th>Item</th><th>Qty</th><th>Supplier / reference</th><th>Purchase cost</th><th>Recorded by</th><th>Receipt file</th>${canManagePrices ? '<th>Cost entry</th>' : ''}</tr></thead><tbody>
 ${rows.map(r => `<tr><td>${fmtDate(r.createdAt)}</td><td><span class="badge ${r.itemType === 'medication' ? 'bg-blue-100 text-blue-700' : 'bg-green-100 text-green-700'}">${r.itemType === 'medication' ? 'Medication' : 'Supply'}</span><div>${esc(r.itemName || '')}${r.strength ? ' · ' + esc(r.strength) : ''}</div>${r.batch ? '<small>Batch ' + esc(r.batch) + ' · ' + esc(r.expiry || '') + '</small>' : ''}</td><td>${Number(r.quantity) || 0} ${esc(r.unit || '')}</td><td>${esc(r.supplier || '—')}${r.reference ? '<br>' + esc(r.reference) : ''}</td><td>KES ${(Number(r.totalCost) || 0).toLocaleString()}<br><small>Unit: KES ${(Number(r.unitCost) || 0).toLocaleString()}</small></td><td>${esc(r.recordedByName || '—')}<br><small>${esc(r.recordedByRole || '')}</small></td><td>${r.receiptDataUrl ? `<button onclick="openStockReceipt('${r.id}')" class="text-blue-700 font-semibold">View / download</button>` : '<span class="text-gray-400">Not attached</span>'}</td>${canManagePrices ? `<td><button onclick="editReceiptCost('${r.id}')" class="text-blue-700 font-semibold">Enter / edit cost</button></td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<p class="text-gray-500">No stock receipts recorded.</p>'}</div>`;
}
async function editReceiptCost(id) {
  if (!['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only Admin or Finance can enter purchase costs', 'error');
  const snap = await db.collection('stockReceipts').doc(id).get();
  if (!snap.exists) return toast('Receipt not found', 'error');
  const receipt = snap.data();
  openModal(`<h3 class="text-xl font-bold mb-2">Purchase cost</h3><p class="text-sm text-gray-600 mb-3">${esc(receipt.itemName || '')} · ${Number(receipt.quantity) || 0} ${esc(receipt.unit || '')}</p>
 <label class="label">Buying price per unit (KES)<input id="receipt_unit_cost" class="input" type="number" min="0" step="0.01" value="${Number(receipt.unitCost) || 0}"></label>
 <p class="text-xs text-gray-500 mt-2">Total purchase cost is calculated from quantity. Medication costs also update the catalogue buying price.</p>
 <div class="flex justify-end gap-2 mt-4"><button onclick="closeModal()" class="btn btn-secondary">Cancel</button><button onclick="saveReceiptCost('${id}')" class="btn btn-primary">Save cost</button></div>`);
}
async function saveReceiptCost(id) {
  var _document$getElementB26;
  if (!['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only Admin or Finance can enter purchase costs', 'error');
  const unitCost = Number((_document$getElementB26 = document.getElementById('receipt_unit_cost')) === null || _document$getElementB26 === void 0 ? void 0 : _document$getElementB26.value);
  if (!Number.isFinite(unitCost) || unitCost < 0) return toast('Enter a valid non-negative buying price', 'error');
  try {
    const receiptRef = db.collection('stockReceipts').doc(id),
      snap = await receiptRef.get();
    if (!snap.exists) return toast('Receipt not found', 'error');
    const receipt = snap.data(),
      batch = db.batch(),
      actor = CURRENT_USER.name || CURRENT_USER.fullName || CURRENT_USER.displayName || CURRENT_USER.email || '';
    batch.update(receiptRef, {
      unitCost,
      totalCost: (Number(receipt.quantity) || 0) * unitCost,
      costUpdatedBy: CURRENT_USER.uid,
      costUpdatedByName: actor,
      costUpdatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    if (receipt.itemType === 'medication' && receipt.itemId) batch.update(db.collection('drugs').doc(receipt.itemId), {
      buyingPrice: unitCost
    });
    await batch.commit();
    await loadCache();
    closeModal();
    toast('Purchase cost saved', 'success');
    renderView('stockReceipts');
  } catch (error) {
    console.error('Purchase cost update failed:', error);
    toast(error.message || 'Could not save purchase cost. Check access and connection.', 'error');
  }
}
async function openStockReceipt(id) {
  if (!['admin', 'finance', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('You do not have access to receipts', 'error');
  try {
    const doc = await db.collection('stockReceipts').doc(id).get();
    const dataUrl = doc.exists && doc.data().receiptDataUrl;
    if (typeof dataUrl !== 'string' || !/^data:(application\/pdf|image\/(?:jpeg|png));base64,/i.test(dataUrl)) {
      return toast('Receipt attachment unavailable', 'error');
    }
    const match = dataUrl.match(/^data:([^;]+);base64,/i);
    const bytes = Uint8Array.from(atob(dataUrl.slice(match[0].length)), function (character) {
      return character.charCodeAt(0);
    });
    const mime = match[1].toLowerCase();
    const url = URL.createObjectURL(new Blob([bytes], {
      type: mime
    }));
    openModal('<div class="flex justify-between items-center mb-3"><h3 class="text-xl font-bold">Stock receipt</h3>' + '<button type="button" class="btn btn-secondary" onclick="closeModal()">Close</button></div>' + (mime === 'application/pdf' ? '<p class="mb-3">Open the PDF to view or share the receipt.</p><a class="btn btn-primary" target="_blank" rel="noopener" href="' + url + '">Open PDF</a>' : '<img alt="Stock receipt" style="max-width:100%;height:auto" src="' + url + '">'), 'max-w-3xl');
    clinicAttachmentUrl = url;
  } catch (error) {
    console.error('Receipt could not be opened:', error);
    toast('Could not open receipt. Check access and connection.', 'error');
  }
}
async function issueSupplyModal(id) {
  if (!mayIssueSupplies()) return toast('You do not have access to issue supplies', 'error');
  const doc = await db.collection('supplies').doc(id).get();
  if (!doc.exists) return toast('Supply not found', 'error');
  const item = doc.data();
  openModal(`<h3 class="text-xl font-bold mb-2">Issue Supply</h3><p class="text-sm text-gray-600 mb-3">${esc(item.name || '')} · Available: <b>${Number(item.stock || 0)} ${esc(item.unit || 'piece')}</b></p>
    <div class="grid grid-cols-2 gap-3">
      <label class="label">Quantity *<input id="issue_quantity" class="input" type="number" min="1" step="1" value="1"></label>
      <label class="label">Patient (optional)<input id="issue_patient" class="input" maxlength="150" placeholder="Patient name"></label>
      <label class="label col-span-2">Purpose / notes<input id="issue_purpose" class="input" maxlength="250" placeholder="e.g. Dressing supplies"></label>
    </div><div class="flex justify-end gap-2 mt-4"><button onclick="closeModal()" class="btn btn-secondary">Cancel</button><button onclick="confirmSupplyIssue('${id}')" class="btn btn-primary">Record issue</button></div>`, 'max-w-xl');
}
async function confirmSupplyIssue(id) {
  var _document$getElementB27, _document$getElementB28, _document$getElementB29;
  if (!mayIssueSupplies()) return toast('You do not have access to issue supplies', 'error');
  const quantity = Number((_document$getElementB27 = document.getElementById('issue_quantity')) === null || _document$getElementB27 === void 0 ? void 0 : _document$getElementB27.value);
  const patientName = ((_document$getElementB28 = document.getElementById('issue_patient')) === null || _document$getElementB28 === void 0 ? void 0 : _document$getElementB28.value.trim()) || '';
  const purpose = ((_document$getElementB29 = document.getElementById('issue_purpose')) === null || _document$getElementB29 === void 0 ? void 0 : _document$getElementB29.value.trim()) || '';
  if (!Number.isInteger(quantity) || quantity <= 0) return toast('Enter a whole quantity greater than zero', 'error');
  const supplyRef = db.collection('supplies').doc(id);
  const issueRef = db.collection('supplyIssues').doc();
  try {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(supplyRef);
      if (!snapshot.exists) throw new Error('Supply not found');
      const item = snapshot.data();
      const stock = Number(item.stock || 0);
      if (stock < quantity) throw new Error(`Only ${stock} ${item.unit || 'piece'} available`);
      transaction.update(supplyRef, {
        stock: stock - quantity,
        lastIssueId: issueRef.id,
        updatedBy: CURRENT_USER.uid,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      transaction.set(issueRef, {
        supplyId: id,
        supplyName: item.name || '',
        quantity,
        unit: item.unit || 'piece',
        patientName,
        purpose,
        issuedBy: CURRENT_USER.uid,
        issuedByName: CURRENT_USER.name || CURRENT_USER.fullName || CURRENT_USER.email || '',
        issuedByRole: CURRENT_USER.role,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    });
    closeModal();
    toast('Supply issue recorded', 'success');
    renderView('supplies');
  } catch (error) {
    console.error('Supply issue failed:', error);
    toast(error.message || 'Could not record supply issue. Check your access and connection.', 'error');
  }
}

// ============================================================
// PHARMACY MODULE
// ============================================================
const PAYMENT_MODES = ['Cash', 'Mpesa', 'SHA', 'Insurance', 'Bank Transfer', 'Card'];
function pharmacyPatientAgeYears(patient) {
  if (!patient) return null;
  const storedAge = Number.parseInt(patient.age, 10);
  if (Number.isFinite(storedAge) && storedAge >= 0) return storedAge;
  if (!patient.dob) return null;
  const dob = new Date(patient.dob);
  if (Number.isNaN(dob.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - dob.getFullYear();
  if (now.getMonth() < dob.getMonth() || now.getMonth() === dob.getMonth() && now.getDate() < dob.getDate()) age--;
  return age >= 0 ? age : null;
}
function isPediatricPharmacyRx(rx) {
  const patient = CACHE.patients.find(p => p.id === rx.patientId);
  const age = pharmacyPatientAgeYears(patient);
  return age !== null && age < 18;
}
async function viewPharmacy(c) {
  const mayDispenseMedication = (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) === 'pharmacy';
  const [drugsSnap, rxSnap, tmplSnap] = await Promise.all([db.collection('drugs').orderBy('name').get(), db.collection('prescriptions').orderBy('createdAt', 'desc').limit(100).get(), db.collection('rxTemplates').orderBy('name').get()]);
  CACHE.drugs = drugsSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  CACHE.rxTemplates = tmplSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  const rxs = rxSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  const pending = rxs.filter(r => r.status === 'pending');
  const dispensed = rxs.filter(r => r.status === 'dispensed');
  const pediatricPending = pending.filter(isPediatricPharmacyRx);
  const pediatricDispensed = dispensed.filter(isPediatricPharmacyRx).slice(0, 20);
  const otherPending = pending.filter(r => !isPediatricPharmacyRx(r));
  const recentDispensed = dispensed.filter(r => !isPediatricPharmacyRx(r)).slice(0, 20);
  const dispensedByIds = [...new Set(recentDispensed.map(r => r.dispensedBy).filter(Boolean))];
  const dispensedByNames = {};
  await Promise.all(dispensedByIds.map(async uid => {
    try {
      const user = await db.collection('users').doc(uid).get();
      if (user.exists) {
        const profile = user.data();
        dispensedByNames[uid] = profile.name || profile.fullName || profile.email || '';
      }
    } catch (error) {
      console.warn('Dispenser name could not be loaded.');
    }
  }));
  const lowStock = CACHE.drugs.filter(d => (d.stock || 0) <= (d.reorder || 0));
  const pediatricStock = CACHE.drugs.filter(d => d.pediatric === true).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const alerts = getExpiryAlerts(CACHE.drugs);
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4 flex-wrap gap-2">
      <h2 class="text-2xl font-bold">Pharmacy</h2>
      <div class="flex gap-2">
        <button onclick="pharmPrescribeModal()" class="btn btn-primary">+ New Prescription</button>
        <button onclick="manageRxTemplates()" class="btn btn-secondary">📋 Templates</button>
        <button onclick="manageDrugCatalog()" class="btn btn-secondary">⚙ Drug Catalog</button>
        <button onclick="openStockRequestModal('medication')" class="btn btn-secondary">Request restock</button>
        <button onclick="scrollToPediatricSection()" class="btn btn-secondary">👶 Pediatric prescriptions (${pediatricPending.length})</button>
      </div>
    </div>

    <div id="pharmacyPediatricSection" class="card p-4 mb-4 border border-purple-200 bg-purple-50/30">
      <div class="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 class="font-semibold text-purple-900 mb-1">Pediatric Medication Section</h3>
          <p class="text-sm text-gray-600">Prescriptions for patients under 18, identified from their recorded age or date of birth. Confirm the prescribed dose and formulation with the prescriber.</p>
        </div>
        <span class="rounded-full bg-purple-100 text-purple-800 px-3 py-1 text-sm font-medium">${pediatricPending.length} awaiting dispensing</span>
      </div>
      <h4 class="font-medium mt-4 mb-2">Pending Pediatric Prescriptions</h4>
      ${pediatricPending.length ? `<table><thead><tr><th>Date</th><th>Patient / age</th><th>Medication and prescribed directions</th><th></th></tr></thead><tbody>
        ${pediatricPending.map(r => {
    const p = CACHE.patients.find(x => x.id === r.patientId);
    const age = pharmacyPatientAgeYears(p);
    return `<tr>
            <td>${fmtDate(r.createdAt)}</td>
            <td>${esc(p ? patientName(p) : '—')}<div class="text-xs text-gray-500">${age === null ? 'Age not recorded' : age + ' years'}</div></td>
            <td>${esc((r.items || []).map(i => `${i.name} ×${i.qty}${i.sig ? ' — ' + i.sig : ''}`).join('; '))}</td>
            <td>${mayDispenseMedication ? `<button onclick="dispenseModal('${r.id}')" class="text-blue-600 text-sm">Review / dispense</button>` : '<span class="text-xs text-gray-500">Pharmacist only</span>'}</td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400 text-sm">No pending pediatric prescriptions.</p>'}
      <details class="mt-3">
        <summary class="cursor-pointer text-sm font-medium text-purple-800">Recently dispensed pediatric prescriptions (${pediatricDispensed.length})</summary>
        ${pediatricDispensed.length ? `<div class="overflow-x-auto mt-2"><table><thead><tr><th>Date</th><th>Patient / age</th><th>Medication and directions</th><th>Dispensed by</th></tr></thead><tbody>
          ${pediatricDispensed.map(r => {
    const p = CACHE.patients.find(x => x.id === r.patientId);
    const age = pharmacyPatientAgeYears(p);
    return `<tr>
              <td>${fmtDate(r.dispensedAt || r.createdAt)}</td>
              <td>${esc(p ? patientName(p) : '—')}<div class="text-xs text-gray-500">${age === null ? 'Age not recorded' : age + ' years'}</div></td>
              <td>${esc((r.items || []).map(i => `${i.name} ×${i.qty}${i.sig ? ' — ' + i.sig : ''}`).join('; '))}</td>
              <td>${esc(r.dispensedByName || dispensedByNames[r.dispensedBy] || '—')}</td>
            </tr>`;
  }).join('')}
        </tbody></table></div>` : '<p class="text-gray-400 text-sm mt-2">No recent pediatric dispensing records in the loaded list.</p>'}
      </details>
    </div>


    <div class="card p-4 mb-4 border border-teal-200 bg-teal-50/30">
      <div class="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 class="font-semibold text-teal-900 mb-1">Pediatric Medication Stock (${pediatricStock.length})</h3>
          <p class="text-sm text-gray-600">Pediatric medicines added from the drug catalogue appear here. Receive deliveries here to keep the pediatric stock count current.</p>
        </div>
        <button onclick="manageDrugCatalog('pediatric')" class="btn btn-secondary">+ Add pediatric medication</button>
      </div>
      ${pediatricStock.length ? `<div class="overflow-x-auto mt-3"><table><thead><tr><th>Medicine</th><th>Form</th><th>Strength</th><th>Price</th><th>In stock</th><th>Reorder at</th><th>Stock actions</th></tr></thead><tbody>
        ${pediatricStock.map(d => `<tr>
          <td>${esc(d.name || '')}</td><td>${esc(d.form || '—')}</td><td>${esc(d.strength || '—')}</td>
          <td>${Number(d.price) || 0}</td><td>${computeStock(d)}</td><td>${Number(d.reorder) || 0}</td>
          <td class="whitespace-nowrap"><button onclick="receiveStockModal('medication','${d.id}')" class="text-teal-700 text-sm font-semibold">Receive</button>
          <button onclick="openStockRequestModal('medication','${d.id}')" class="text-blue-700 text-sm ml-2">Request restock</button></td>
        </tr>`).join('')}
      </tbody></table></div>` : '<p class="text-sm text-gray-500 mt-3">No pediatric medicines are marked yet. Use “Add pediatric medication” to add one; it will start at zero stock until a delivery is recorded.</p>'}
    </div>

    ${lowStock.length ? `<div class="card p-3 mb-4 bg-red-50 border border-red-200">
      <b class="text-red-700">⚠ Low stock:</b>
      <span class="text-sm">${lowStock.map(d => `${esc(d.name)} (${d.stock || 0})`).join(', ')}</span>
    </div>` : ''}
${alerts.expired.length ? `<div class="card p-3 mb-4 bg-red-50 border border-red-300">
  <b class="text-red-700">🔴 Expired batches (${alerts.expired.length}):</b>
  <div class="text-sm mt-1">${alerts.expired.map(a => `${esc(a.drug.name)} — batch ${esc(a.batch.batch)} (${a.batch.qty} units, expired ${a.batch.expiry})`).join('<br>')}</div>
  <div class="text-xs text-red-600 mt-2">Remove these from stock immediately.</div>
</div>` : ''}

${alerts.urgent.length ? `<div class="card p-3 mb-4 bg-orange-50 border border-orange-300">
  <b class="text-orange-800">🟠 Expiring within 30 days (${alerts.urgent.length}):</b>
  <div class="text-sm mt-1">${alerts.urgent.map(a => `${esc(a.drug.name)} — batch ${esc(a.batch.batch)} (${a.batch.qty} units, ${a.status.label})`).join('<br>')}</div>
  <div class="text-xs text-orange-600 mt-2">Dispense these first (FIFO).</div>
</div>` : ''}

${alerts.soon.length ? `<div class="card p-3 mb-4 bg-yellow-50 border border-yellow-300">
  <b class="text-yellow-800">🟡 Expiring within 90 days (${alerts.soon.length}):</b>
  <div class="text-xs mt-1">${alerts.soon.map(a => `${esc(a.drug.name)} — batch ${esc(a.batch.batch)} (${a.status.label})`).join(' · ')}</div>
</div>` : ''}
    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Prescription Templates (${CACHE.rxTemplates.length})</h3>
      ${CACHE.rxTemplates.length ? `<div class="flex flex-wrap gap-2">
        ${CACHE.rxTemplates.map(t => `
          <button onclick="pharmPrescribeModal(null, '${t.id}')" class="px-3 py-2 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded text-sm">
            📋 ${esc(t.name)}
          </button>
        `).join('')}
      </div>` : '<p class="text-gray-400 text-sm">No templates yet. Create one from the prescription form or by clicking "📋 Templates".</p>'}
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Other Pending Prescriptions (${otherPending.length})</h3>
      ${otherPending.length ? `<table><thead><tr><th>Date</th><th>Patient</th><th>Items</th><th></th></tr></thead><tbody>
        ${otherPending.map(r => {
    const p = CACHE.patients.find(x => x.id === r.patientId);
    return `<tr>
            <td>${fmtDate(r.createdAt)}</td>
            <td>${esc(p ? patientName(p) : '—')}</td>
            <td>${esc((r.items || []).map(i => `${i.name} x${i.qty}`).join(', '))}</td>
            <td>${mayDispenseMedication ? `<button onclick="dispenseModal('${r.id}')" class="text-blue-600 text-sm">Dispense</button>` : '<span class="text-xs text-gray-500">Pharmacist only</span>'}</td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No other pending prescriptions.</p>'}
    </div>

    <div class="card p-4">
      <h3 class="font-semibold mb-2">Recently Dispensed (other patients)</h3>
      ${recentDispensed.length ? `<table><thead><tr><th>Date</th><th>Patient</th><th>Items</th><th>Dispensed by</th></tr></thead><tbody>
        ${recentDispensed.map(r => {
    const p = CACHE.patients.find(x => x.id === r.patientId);
    return `<tr>
            <td>${fmtDate(r.dispensedAt || r.createdAt)}</td>
            <td>${esc(p ? patientName(p) : '—')}</td>
            <td>${esc((r.items || []).map(i => `${i.name} x${i.qty}`).join(', '))}</td>
            <td>${esc(r.dispensedByName || dispensedByNames[r.dispensedBy] || '—')}</td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">None.</p>'}
    </div>`;
}
function pharmSelectPatient(pid) {
  pharmPrescribeModal(pid);
}
function pharmPrescribeModal(pid, templateId) {
  const drugs = CACHE.drugs;
  const tmpl = templateId ? (CACHE.rxTemplates || []).find(t => t.id === templateId) : null;
  openModal(`
    <h3 class="text-xl font-bold mb-4">New Prescription ${tmpl ? '— ' + esc(tmpl.name) : ''}</h3>

    ${(CACHE.rxTemplates || []).length ? `
      <div class="mb-3">
        <label class="label">Quick template (optional)</label>
        <select id="pp_template" class="input" onchange="loadTemplateIntoForm(this.value)">
          <option value="">— Use blank form —</option>
          ${(CACHE.rxTemplates || []).map(t => `<option value="${t.id}" ${templateId === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
        </select>
      </div>
    ` : ''}

    <div class="mb-3">
      <label class="label">Patient *</label>
      <input id="pp_patient" class="input" placeholder="Type name…" ${pid ? 'disabled' : ''}>
      <div id="pp_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>

    <div id="pp_items" class="space-y-2 mb-3"></div>
        <div id="pp_warnings"></div>
    <div class="flex gap-2 mb-3">
      <button onclick="addRxItem()" class="btn btn-secondary text-sm">+ Add Drug</button>
      <button onclick="saveAsTemplateModal()" class="btn btn-secondary text-sm">💾 Save as Template</button>
    </div>

    <div class="mb-3"><label class="label">Notes</label><textarea id="pp_notes" class="input" rows="2">${tmpl && tmpl.notes ? esc(tmpl.notes) : ''}</textarea></div>

    <div class="flex justify-end gap-2">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="savePrescription()" class="btn btn-primary">Save Prescription</button>
    </div>
  `, 'max-w-3xl');
  patientPicker('pp_patient', () => {});
  if (pid) {
    const p = CACHE.patients.find(x => x.id === pid);
    if (p) {
      const inp = document.getElementById('pp_patient');
      inp.value = patientName(p);
      inp.dataset.patientId = pid;
    }
  }
  // Prefill from template or add one blank row
  if (tmpl && tmpl.items && tmpl.items.length) {
    tmpl.items.forEach(it => addRxItem(it));
  } else {
    addRxItem();
  }
}
function loadTemplateIntoForm(templateId) {
  const wrap = document.getElementById('pp_items');
  wrap.innerHTML = '';
  if (!templateId) {
    addRxItem();
    return;
  }
  const t = (CACHE.rxTemplates || []).find(x => x.id === templateId);
  if (!t) return;
  (t.items || []).forEach(it => addRxItem(it));
  const notes = document.getElementById('pp_notes');
  if (notes && t.notes) notes.value = t.notes;
}
function addRxItem(preset) {
  var _preDrug$price;
  const wrap = document.getElementById('pp_items');
  const id = 'rx_' + Date.now() + Math.random().toString(36).slice(2, 6);
  const drugs = CACHE.drugs || [];
  const preDrugId = (preset === null || preset === void 0 ? void 0 : preset.drugId) || '';
  const preDrug = drugs.find(d => d.id === preDrugId);
  const preDrugName = (preDrug === null || preDrug === void 0 ? void 0 : preDrug.name) || (preset === null || preset === void 0 ? void 0 : preset.name) || '';
  const preQty = (preset === null || preset === void 0 ? void 0 : preset.qty) || 1;
  const preSig = (preset === null || preset === void 0 ? void 0 : preset.sig) || '';
  const preDisplay = preDrug ? preDrug.name + (preDrug.strength ? ' · ' + preDrug.strength : '') : preDrugName;
  const prePrice = Number((_preDrug$price = preDrug === null || preDrug === void 0 ? void 0 : preDrug.price) !== null && _preDrug$price !== void 0 ? _preDrug$price : preset === null || preset === void 0 ? void 0 : preset.price) || 0;
  wrap.appendChild(el(`<div class="grid grid-cols-12 gap-2 items-end" id="${id}">
    <div class="col-span-6 relative">
      <label class="label">Drug</label>
      <input class="input rx-drug" autocomplete="off" placeholder="Start typing a drug name…" value="${esc(preDisplay)}"
        data-drug-id="${esc((preDrug === null || preDrug === void 0 ? void 0 : preDrug.id) || '')}" data-drug-name="${esc((preDrug === null || preDrug === void 0 ? void 0 : preDrug.name) || '')}" data-price="${prePrice}" data-display-value="${esc(preDrug ? preDisplay : '')}"
        oninput="searchRxDrug('${id}', this.value)" onfocus="searchRxDrug('${id}', this.value)" onkeydown="handleRxDrugKeydown(event, '${id}')">
      <div id="${id}_suggestions" class="hidden absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-lg"></div>
    </div>
    <div class="col-span-2"><label class="label">Qty</label><input type="number" class="input rx-qty" value="${preQty}" min="1"></div>
    <div class="col-span-3"><label class="label">Dosage / Frequency</label><input class="input rx-sig" placeholder="e.g. 1 tab TID x 5d" value="${esc(preSig)}"></div>
    <div class="col-span-1"><button onclick="document.getElementById('${id}').remove();refreshInteractionWarnings()" class="btn btn-danger w-full">×</button></div>
  </div>`));
  refreshInteractionWarnings();
}
function searchRxDrug(rowId, query) {
  const row = document.getElementById(rowId);
  const input = row === null || row === void 0 ? void 0 : row.querySelector('.rx-drug');
  const list = document.getElementById(rowId + '_suggestions');
  if (!input || !list) return;
  if (input.value !== input.dataset.displayValue) {
    input.dataset.drugId = '';
    input.dataset.drugName = '';
    input.dataset.price = '0';
    input.dataset.displayValue = '';
  }
  const q = String(query || '').trim().toLowerCase();
  if (!q) {
    list.innerHTML = '';
    list.classList.add('hidden');
    refreshInteractionWarnings();
    return;
  }
  const matches = (CACHE.drugs || []).filter(d => [d.name, d.strength, d.form].some(value => String(value || '').toLowerCase().includes(q))).slice(0, 8);
  list.innerHTML = matches.length ? matches.map(d => `
    <button type="button" class="block w-full border-b border-gray-100 px-3 py-2 text-left hover:bg-teal-50"
      onclick="selectRxDrug('${rowId}', '${d.id}')">
      <span class="font-medium">${esc(d.name || '')}</span>
      <span class="block text-xs text-gray-500">${esc([d.strength, d.form].filter(Boolean).join(' · ') || 'Medicine')} · ${computeStock(d)} in stock${d.pediatric === true ? ' · Pediatric' : ''}</span>
    </button>`).join('') : '<div class="px-3 py-2 text-sm text-gray-500">No matching medicine in the catalogue.</div>';
  list.classList.remove('hidden');
  refreshInteractionWarnings();
}
function selectRxDrug(rowId, drugId) {
  const row = document.getElementById(rowId);
  const input = row === null || row === void 0 ? void 0 : row.querySelector('.rx-drug');
  const list = document.getElementById(rowId + '_suggestions');
  const drug = (CACHE.drugs || []).find(d => d.id === drugId);
  if (!input || !drug) return;
  input.value = drug.name + (drug.strength ? ' · ' + drug.strength : '');
  input.dataset.drugId = drug.id;
  input.dataset.drugName = drug.name || '';
  input.dataset.price = String(Number(drug.price) || 0);
  input.dataset.displayValue = input.value;
  if (list) {
    list.innerHTML = '';
    list.classList.add('hidden');
  }
  refreshInteractionWarnings();
}
function handleRxDrugKeydown(event, rowId) {
  var _document$getElementB30;
  if (event.key !== 'Enter') return;
  const first = (_document$getElementB30 = document.getElementById(rowId + '_suggestions')) === null || _document$getElementB30 === void 0 ? void 0 : _document$getElementB30.querySelector('button');
  if (first) {
    event.preventDefault();
    first.click();
  }
}
function currentRxDrugNames() {
  return [...document.querySelectorAll('#pp_items > div')].map(r => {
    const input = r.querySelector('.rx-drug');
    return input ? (input.dataset.drugName || input.value || '').trim() || null : null;
  }).filter(Boolean);
}
function currentRxDrugNames() {
  return [...document.querySelectorAll('#pp_items > div')].map(r => {
    const sel = r.querySelector('.rx-drug');
    const nameInp = r.querySelector('.rx-drug-name');
    if (sel) {
      const opt = sel.options[sel.selectedIndex];
      return opt && opt.value ? opt.dataset.name : null;
    }
    return ((nameInp === null || nameInp === void 0 ? void 0 : nameInp.value) || '').trim() || null;
  }).filter(Boolean);
}
function refreshInteractionWarnings() {
  const names = currentRxDrugNames();
  const warnings = checkInteractions(names);
  renderInteractionWarnings(warnings, 'pp_warnings');
}
function rxDrugChange(sel) {
  // Reserved for future use
}
async function savePrescription() {
  const inp = document.getElementById('pp_patient');
  const patientId = inp.dataset.patientId;
  if (!patientId) return toast('Select patient', 'error');
  const rows = [...document.querySelectorAll('#pp_items > div')];
  let missingCatalogSelection = false;
  const items = rows.map(r => {
    const drugInput = r.querySelector('.rx-drug');
    const qty = parseInt(r.querySelector('.rx-qty').value) || 0;
    const sig = r.querySelector('.rx-sig').value.trim();
    const typedName = ((drugInput === null || drugInput === void 0 ? void 0 : drugInput.dataset.drugName) || (drugInput === null || drugInput === void 0 ? void 0 : drugInput.value) || '').trim();
    const drugId = (drugInput === null || drugInput === void 0 ? void 0 : drugInput.dataset.drugId) || null;
    const price = Number(drugInput === null || drugInput === void 0 ? void 0 : drugInput.dataset.price) || 0;
    if (!typedName) return null;
    if ((CACHE.drugs || []).length && !drugId) {
      missingCatalogSelection = true;
      return null;
    }
    return {
      drugId,
      name: typedName,
      qty,
      sig,
      price,
      total: price * qty
    };
  }).filter(Boolean);
  if (missingCatalogSelection) return toast('Choose each medicine from the catalogue suggestions before saving.', 'error');
  if (!items.length) return toast('Add at least one drug', 'error');

  // Interaction check on save
  const warnings = checkInteractions(items.map(i => i.name));
  if (warnings.length) {
    const hasSevere = warnings.some(w => w.severity === 'severe');
    const summary = warnings.map(w => `• [${w.severity.toUpperCase()}] ${w.drugA} + ${w.drugB}: ${w.effect}`).join('\n');
    const ok = confirm((hasSevere ? '⛔ SEVERE drug interaction detected!\n\n' : '⚠️ Drug interaction(s) detected:\n\n') + summary + '\n\nContinue and save anyway?');
    if (!ok) return;
  }
  const visit = await getOrCreateTodayVisit(patientId);
  await db.collection('prescriptions').add({
    patientId,
    visitId: visit.id,
    date: todayStr(),
    items,
    notes: document.getElementById('pp_notes').value.trim(),
    status: 'pending',
    interactions: warnings,
    hasSevereInteraction: warnings.some(w => w.severity === 'severe'),
    prescriberId: CURRENT_USER.uid,
    prescriberName: CURRENT_USER.name || CURRENT_USER.email,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast('Prescription saved', 'success');
  closeModal();
  renderView('pharmacy');
}
async function dispenseModal(rxId) {
  if ((CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) !== 'pharmacy') return toast('Only pharmacy staff can dispense medication', 'error');
  const doc = await db.collection('prescriptions').doc(rxId).get();
  const r = doc.data();
  const p = CACHE.patients.find(x => x.id === r.patientId);
  const warnings = r.interactions || checkInteractions((r.items || []).map(i => i.name));
  openModal(`
    <h3 class="text-xl font-bold mb-3">Dispense Prescription</h3>
    <p class="text-sm text-gray-600 mb-3">Patient: <b>${esc(p ? patientName(p) : '—')}</b></p>

    ${warnings.length ? `
      <div class="mb-3 border rounded p-3 ${warnings.some(w => w.severity === 'severe') ? 'bg-red-50 border-red-300' : 'bg-orange-50 border-orange-300'}">
        <div class="font-bold mb-2 ${warnings.some(w => w.severity === 'severe') ? 'text-red-800' : 'text-orange-800'}">
          ⚠️ Interactions (${warnings.length})
        </div>
        ${warnings.map(w => `<div class="text-sm ${w.severity === 'severe' ? 'text-red-700' : w.severity === 'moderate' ? 'text-orange-700' : 'text-yellow-700'}">
          <b>${w.severity.toUpperCase()}:</b> ${esc(w.drugA)} + ${esc(w.drugB)} — ${esc(w.effect)}
        </div>`).join('')}
      </div>
    ` : ''}

        <table class="mb-3"><thead><tr><th>Drug</th><th>Qty</th><th>Sig</th><th>In stock</th></tr></thead><tbody>
      ${(r.items || []).map(i => {
    const d = CACHE.drugs.find(x => x.id === i.drugId);
    return `<tr><td>${esc(i.name)}</td><td>${i.qty}</td><td>${esc(i.sig || '')}</td>
        <td>${d ? computeStock(d) : '—'}</td></tr>`;
  }).join('')}
    </tbody></table>

    <div class="flex justify-end gap-2">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="confirmDispense('${rxId}')" class="btn btn-primary">Confirm Dispense</button>
    </div>
  `, warnings.length ? 'max-w-3xl' : 'max-w-2xl');
}
async function confirmDispense(rxId) {
  if ((CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) !== 'pharmacy') return toast('Only pharmacy staff can dispense medication', 'error');
  const rxRef = db.collection('prescriptions').doc(rxId),
    stamp = firebase.firestore.FieldValue.serverTimestamp(),
    actorName = CURRENT_USER.name || CURRENT_USER.fullName || CURRENT_USER.displayName || CURRENT_USER.email || '';
  try {
    await db.runTransaction(async tx => {
      const rxSnap = await tx.get(rxRef);
      if (!rxSnap.exists) throw new Error('Prescription not found');
      const rx = rxSnap.data();
      if (rx.status !== 'pending') throw new Error('This prescription has already been processed.');
      const totals = new Map();
      for (const line of rx.items || []) {
        if (!line.drugId) continue;
        const qty = Number(line.qty);
        if (!Number.isInteger(qty) || qty <= 0) throw new Error('Prescription contains an invalid medication quantity.');
        const item = totals.get(line.drugId) || {
          qty: 0,
          name: line.name || ''
        };
        item.qty += qty;
        totals.set(line.drugId, item);
      }
      const refs = [...totals.keys()].map(id => [id, db.collection('drugs').doc(id)]);
      const snaps = await Promise.all(refs.map(([, ref]) => tx.get(ref)));
      for (let i = 0; i < refs.length; i++) {
        const [id, ref] = refs[i],
          snap = snaps[i],
          requested = totals.get(id).qty;
        if (!snap.exists) throw new Error('Medication is missing from the drug catalog.');
        const drug = snap.data(),
          available = computeStock(drug);
        if (available < requested) throw new Error(`Insufficient stock for ${drug.name || totals.get(id).name}: ${available} available, ${requested} required.`);
        let update = {
          updatedBy: CURRENT_USER.uid,
          updatedAt: stamp
        };
        if (drug.batches && drug.batches.length) {
          let left = requested;
          const batches = drug.batches.map(b => ({
            ...b
          })).sort((a, b) => (a.expiry ? new Date(a.expiry) : new Date('9999-12-31')) - (b.expiry ? new Date(b.expiry) : new Date('9999-12-31')));
          for (const batch of batches) {
            if (left <= 0) break;
            if (batch.expiry && new Date(batch.expiry) < new Date(todayStr2())) continue;
            const take = Math.min(Number(batch.qty) || 0, left);
            batch.qty = (Number(batch.qty) || 0) - take;
            left -= take;
          }
          if (left > 0) throw new Error('Not enough unexpired batch stock is available.');
          update.batches = batches;
          update.stock = computeStock({
            ...drug,
            batches
          });
        } else update.stock = (Number(drug.stock) || 0) - requested;
        const movement = db.collection('stockMovements').doc();
        update.lastIssueId = movement.id;
        tx.update(ref, update);
        tx.set(movement, {
          type: 'medication_dispensed',
          itemType: 'medication',
          itemId: id,
          itemName: drug.name || totals.get(id).name || '',
          quantity: requested,
          unit: drug.unit || 'unit',
          prescriptionId: rxId,
          recordedBy: CURRENT_USER.uid,
          recordedByName: actorName,
          recordedByRole: CURRENT_USER.role,
          createdAt: stamp
        });
      }
      tx.update(rxRef, {
        status: 'dispensed',
        dispensedAt: stamp,
        dispensedBy: CURRENT_USER.uid,
        dispensedByName: actorName
      });
    });
    await loadCache();
    toast('Medication dispensed and stock deducted', 'success');
    closeModal();
    renderView('pharmacy');
  } catch (error) {
    console.error('Medication dispensing failed:', error);
    toast(error.message || 'Could not dispense medication. Check stock and access.', 'error');
  }
}
async function manageDrugCatalog(group = 'general') {
  if (!['admin', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only Admin or Pharmacy can manage the medication catalogue', 'error');
  const canSetPrices = (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) === 'admin';
  const snap = await db.collection('drugs').orderBy('name').get(),
    allItems = snap.docs.map(d => ({
      id: d.id,
      ...d.data()
    })),
    items = allItems.filter(d => d.pediatric !== true);
  openModal(`
  <div class="flex justify-between mb-3"><h3 class="text-xl font-bold">Drug Catalog</h3><button onclick="closeModal()" class="btn btn-secondary">Close</button></div>
  <p class="text-sm text-gray-500 mb-3">General medicines stay in this catalogue. Choose Pediatric when adding a child-specific stock item; pediatric items are managed in Pharmacy → Pediatric Medication Stock. New items start at zero stock. Only Admin and Finance can enter or change prices.</p>
  <div class="grid grid-cols-5 gap-2 mb-2"><input id="dc_name" class="input col-span-2" placeholder="Name"><input id="dc_strength" class="input" placeholder="Strength">${canSetPrices ? '<input id="dc_price" type="number" class="input" min="0" step="0.01" placeholder="Selling price"><input id="dc_buying_price" type="number" class="input" min="0" step="0.01" placeholder="Buying price">' : '<div class="col-span-2 rounded-lg bg-slate-50 p-2 text-sm text-slate-600">Prices are entered by Admin or Finance.</div>'}</div>
  <div class="grid grid-cols-5 gap-2 mb-3"><input id="dc_form" class="input" placeholder="Form"><input id="dc_reorder" type="number" class="input" min="0" step="1" placeholder="Reorder level"><button onclick="addDrug()" class="btn btn-primary col-span-3">+ Add Drug (zero stock)</button></div>
  <div class="mb-3 max-w-xs"><label class="label">Medication section<select id="dc_pediatric" class="input"><option value="false" ${group === 'general' ? 'selected' : ''}>General catalogue</option><option value="true" ${group === 'pediatric' ? 'selected' : ''}>Pediatric stock</option></select></label></div>
  <div class="max-h-96 overflow-y-auto"><table><thead><tr><th>Name</th><th>Form</th><th>Strength</th><th>Selling price</th><th>Buying price</th><th>Stock</th><th>Batches</th><th>Reorder</th><th>Actions</th></tr></thead><tbody>
  ${items.map(d => `<tr id="dc_row_${d.id}">
   <td><input class="input dc-edit-name" value="${esc(d.name)}" style="display:none"><span class="dc-view-name">${esc(d.name)}</span></td>
   <td><input class="input dc-edit-form" value="${esc(d.form || '')}" style="display:none"><span class="dc-view-form">${esc(d.form || '')}</span></td>
   <td><input class="input dc-edit-strength" value="${esc(d.strength || '')}" style="display:none"><span class="dc-view-strength">${esc(d.strength || '')}</span></td>
   <td>${canSetPrices ? `<input type="number" class="input dc-edit-price" value="${Number(d.price) || 0}" style="display:none">` : ''}<span class="dc-view-price">${Number(d.price) || 0}</span></td>
   <td>${canSetPrices ? `<input type="number" class="input dc-edit-buying-price" value="${Number(d.buyingPrice) || 0}" style="display:none">` : ''}<span class="dc-view-buying-price">${Number(d.buyingPrice) || 0}</span></td>
   <td><span class="dc-view-stock">${computeStock(d)}</span></td>
   <td><button onclick="manageDrugBatches('${d.id}')" class="text-purple-600 text-sm">📦 ${(d.batches || []).length}</button></td>
   <td><input type="number" class="input dc-edit-reorder" value="${Number(d.reorder) || 0}" style="display:none"><span class="dc-view-reorder">${Number(d.reorder) || 0}</span></td>
   <td class="whitespace-nowrap"><button onclick="receiveStockModal('medication','${d.id}')" class="text-teal-700 text-sm font-semibold">Receive</button>
   <button class="dc-edit-btn text-blue-600 text-sm ml-2" onclick="editDrugRow('${d.id}')">Edit</button><button class="dc-save-btn text-green-600 text-sm hidden" onclick="saveDrugRow('${d.id}')">Save</button>
   <button class="dc-cancel-btn text-gray-500 text-sm hidden" onclick="cancelDrugRow('${d.id}')">Cancel</button><button class="dc-del-btn text-red-600 text-sm ml-2" onclick="delDrug('${d.id}')">Delete</button></td>
  </tr>`).join('')}</tbody></table></div>`, 'max-w-6xl');
}
function editDrugRow(id) {
  const r = document.getElementById('dc_row_' + id);
  r.querySelectorAll('.dc-edit-name,.dc-edit-form,.dc-edit-strength,.dc-edit-price,.dc-edit-buying-price,.dc-edit-reorder').forEach(x => {
    if (x) x.style.display = '';
  });
  r.querySelectorAll('span[class^="dc-view-"]').forEach(x => x.style.display = 'none');
  r.querySelector('.dc-edit-btn').classList.add('hidden');
  r.querySelector('.dc-del-btn').classList.add('hidden');
  r.querySelector('.dc-save-btn').classList.remove('hidden');
  r.querySelector('.dc-cancel-btn').classList.remove('hidden');
}
function cancelDrugRow(id) {
  const r = document.getElementById('dc_row_' + id);
  r.querySelectorAll('.dc-edit-name,.dc-edit-form,.dc-edit-strength,.dc-edit-price,.dc-edit-buying-price,.dc-edit-reorder').forEach(x => {
    if (x) x.style.display = 'none';
  });
  r.querySelectorAll('span[class^="dc-view-"]').forEach(x => x.style.display = '');
  r.querySelector('.dc-edit-btn').classList.remove('hidden');
  r.querySelector('.dc-del-btn').classList.remove('hidden');
  r.querySelector('.dc-save-btn').classList.add('hidden');
  r.querySelector('.dc-cancel-btn').classList.add('hidden');
}
async function saveDrugRow(id) {
  if (!['admin', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only Admin or Pharmacy can edit catalogue details', 'error');
  const r = document.getElementById('dc_row_' + id),
    data = {
      name: r.querySelector('.dc-edit-name').value.trim(),
      form: r.querySelector('.dc-edit-form').value.trim(),
      strength: r.querySelector('.dc-edit-strength').value.trim(),
      reorder: Number(r.querySelector('.dc-edit-reorder').value) || 0
    };
  if (CURRENT_USER.role === 'admin') {
    var _r$querySelector, _r$querySelector2;
    data.price = Number((_r$querySelector = r.querySelector('.dc-edit-price')) === null || _r$querySelector === void 0 ? void 0 : _r$querySelector.value);
    data.buyingPrice = Number((_r$querySelector2 = r.querySelector('.dc-edit-buying-price')) === null || _r$querySelector2 === void 0 ? void 0 : _r$querySelector2.value);
  }
  if (!data.name || !Number.isInteger(data.reorder) || data.reorder < 0) return toast('Enter a name and valid reorder level', 'error');
  if (CURRENT_USER.role === 'admin' && (!Number.isFinite(data.price) || data.price < 0 || !Number.isFinite(data.buyingPrice) || data.buyingPrice < 0)) return toast('Enter valid non-negative prices', 'error');
  try {
    await db.collection('drugs').doc(id).update(data);
    await loadCache();
    toast('Drug details updated', 'success');
    r.querySelector('.dc-view-name').textContent = data.name;
    r.querySelector('.dc-view-form').textContent = data.form || '—';
    r.querySelector('.dc-view-strength').textContent = data.strength || '—';
    r.querySelector('.dc-view-reorder').textContent = data.reorder;
    if (data.price != null) r.querySelector('.dc-view-price').textContent = data.price;
    if (data.buyingPrice != null) r.querySelector('.dc-view-buying-price').textContent = data.buyingPrice;
    cancelDrugRow(id);
  } catch (error) {
    toast(error.message || 'Could not save drug details. Check access and connection.', 'error');
  }
}
async function addDrug() {
  var _document$getElementB31;
  if (!['admin', 'pharmacy'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only Pharmacy or Admin can add medicines', 'error');
  const canSetPrices = (CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) === 'admin',
    name = document.getElementById('dc_name').value.trim(),
    price = canSetPrices ? Number(document.getElementById('dc_price').value) || 0 : 0,
    buyingPrice = canSetPrices ? Number(document.getElementById('dc_buying_price').value) || 0 : 0,
    reorder = Number(document.getElementById('dc_reorder').value) || 0;
  const pediatric = ((_document$getElementB31 = document.getElementById('dc_pediatric')) === null || _document$getElementB31 === void 0 ? void 0 : _document$getElementB31.value) === 'true';
  if (!name) return toast('Name required', 'error');
  if (!Number.isInteger(reorder) || reorder < 0 || !Number.isFinite(price) || price < 0 || !Number.isFinite(buyingPrice) || buyingPrice < 0) return toast('Enter valid prices and reorder level', 'error');
  await db.collection('drugs').add({
    name,
    form: document.getElementById('dc_form').value.trim(),
    strength: document.getElementById('dc_strength').value.trim(),
    price,
    buyingPrice,
    stock: 0,
    reorder,
    pediatric,
    createdBy: CURRENT_USER.uid,
    createdByName: CURRENT_USER.name || CURRENT_USER.fullName || CURRENT_USER.displayName || CURRENT_USER.email || '',
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast(pediatric ? 'Pediatric medication added with zero stock. Use Receive to record its delivery.' : 'Drug added with zero stock. Use Receive to record stock.', 'success');
  manageDrugCatalog(pediatric ? 'pediatric' : 'general');
}
async function manageDrugPrices() {
  if (!['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only Admin or Finance can manage medication prices', 'error');
  const snap = await db.collection('drugs').orderBy('name').get(),
    items = snap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));
  openModal(`<div class="flex justify-between items-center mb-3"><div><h3 class="text-xl font-bold">Medication Prices</h3><p class="text-sm text-gray-500">Admin and Finance can change buying and selling prices.</p></div><button onclick="closeModal()" class="btn btn-secondary">Close</button></div>
 <div class="max-h-[70vh] overflow-auto"><table><thead><tr><th>Medication</th><th>Selling price (KES)</th><th>Buying price (KES)</th><th></th></tr></thead><tbody>
 ${items.map(d => `<tr id="price_row_${d.id}"><td>${esc(d.name || '')}${d.strength ? ' · ' + esc(d.strength) : ''}${d.pediatric === true ? ' <span class="badge bg-pink-100 text-pink-700">Pediatric</span>' : ''}</td><td><input class="input price-selling" type="number" min="0" step="0.01" value="${Number(d.price) || 0}"></td><td><input class="input price-buying" type="number" min="0" step="0.01" value="${Number(d.buyingPrice) || 0}"></td><td><button onclick="saveDrugPrices('${d.id}')" class="btn btn-primary">Save</button></td></tr>`).join('')}</tbody></table></div>`, 'max-w-5xl');
}
async function saveDrugPrices(id) {
  var _row$querySelector, _row$querySelector2;
  if (!['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return toast('Only Admin or Finance can change medication prices', 'error');
  const row = document.getElementById('price_row_' + id),
    buyingPrice = Number(row === null || row === void 0 || (_row$querySelector = row.querySelector('.price-buying')) === null || _row$querySelector === void 0 ? void 0 : _row$querySelector.value),
    price = Number(row === null || row === void 0 || (_row$querySelector2 = row.querySelector('.price-selling')) === null || _row$querySelector2 === void 0 ? void 0 : _row$querySelector2.value);
  if (!Number.isFinite(buyingPrice) || buyingPrice < 0 || !Number.isFinite(price) || price < 0) return toast('Enter valid non-negative prices', 'error');
  try {
    await db.collection('drugs').doc(id).update({
      buyingPrice,
      price
    });
    await loadCache();
    toast('Medication prices saved', 'success');
  } catch (error) {
    toast(error.message || 'Could not save medication prices. Check permissions and connection.', 'error');
  }
}
async function restockDrug(id) {
  return receiveStockModal('medication', id);
}
async function delDrug(id) {
  if (!confirm('Delete drug?')) return;
  await db.collection('drugs').doc(id).delete();
  manageDrugCatalog();
}

// ============================================================
// ORTHOPEDICS MODULE
// ============================================================
async function viewOrthopedics(c) {
  const snap = await db.collection('orthoCases').orderBy('createdAt', 'desc').get();
  const cases = snap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4">
      <h2 class="text-2xl font-bold">Orthopedics</h2>
      <button onclick="orthoNewCaseModal()" class="btn btn-primary">+ New Case</button>
    </div>
    <div id="orthopedicsAppointmentReminders"></div>
    <div class="card p-4">
      ${cases.length ? `<table><thead><tr>
        <th>Date</th><th>Patient</th><th>Injury</th><th>Procedure</th><th>Next follow-up</th><th></th>
      </tr></thead><tbody>
      ${cases.map(x => {
    const p = CACHE.patients.find(y => y.id === x.patientId);
    return `<tr>
          <td>${fmtDate(x.createdAt)}</td>
          <td>${esc(p ? patientName(p) : '—')}</td>
          <td>${esc(x.injury || '')}</td>
          <td>${esc(x.procedure || '')}</td>
          <td>${esc(x.followUp || '—')}</td>
          <td><button onclick="orthoViewCase('${x.id}')" class="text-blue-600 text-sm">Open</button></td>
        </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No orthopedic cases yet.</p>'}
    </div>`;
  renderAppointmentReminders(c.querySelector('#orthopedicsAppointmentReminders'));
}
function orthoSelectPatient(pid) {
  orthoNewCaseModal(pid);
}
function orthoNewCaseModal(pid) {
  openModal(`
    <h3 class="text-xl font-bold mb-4">New Orthopedic Case</h3>
    <div class="mb-3">
      <label class="label">Patient *</label>
      <input id="oc_patient" class="input" placeholder="Type name…" ${pid ? 'disabled' : ''}>
      <div id="oc_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Mechanism of Injury</label><textarea id="oc_mech" class="input" rows="2"></textarea></div>
      <div><label class="label">Injury / Diagnosis</label><input id="oc_injury" class="input" placeholder="e.g. Closed fracture right radius"></div>
      <div><label class="label">Side / Region</label><input id="oc_region" class="input" placeholder="e.g. Right forearm"></div>
      <div><label class="label">Procedure</label>
        <select id="oc_procedure" class="input">
          <option value="">— Select —</option>
          <option>POP Cast</option><option>Backslab</option><option>Skin Traction</option>
          <option>Closed Reduction</option><option>Open Reduction</option><option>Wound Dressing</option>
          <option>Joint Aspiration</option><option>Physiotherapy Referral</option><option>Other</option>
        </select>
      </div>
      <div><label class="label">Anesthesia</label>
        <select id="oc_anesthesia" class="input">
          <option value="">—</option><option>None</option><option>Local</option><option>Regional</option><option>General</option>
        </select>
      </div>
      <div><label class="label">Next Follow-up</label><input id="oc_followup" type="date" class="input"></div>
      <div class="col-span-2"><label class="label">Clinical Notes</label><textarea id="oc_notes" class="input" rows="3"></textarea></div>
    </div>
    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveOrthoCase()" class="btn btn-primary">Save Case</button>
    </div>
  `);
  patientPicker('oc_patient', () => {});
  if (pid) {
    const p = CACHE.patients.find(x => x.id === pid);
    if (p) {
      const inp = document.getElementById('oc_patient');
      inp.value = patientName(p);
      inp.dataset.patientId = pid;
    }
  }
}
async function saveOrthoCase() {
  const inp = document.getElementById('oc_patient');
  const patientId = inp.dataset.patientId;
  if (!patientId) return toast('Select patient', 'error');
  const visit = await getOrCreateTodayVisit(patientId);
  await db.collection('orthoCases').add({
    patientId,
    visitId: visit.id,
    date: todayStr(),
    mechanism: document.getElementById('oc_mech').value.trim(),
    injury: document.getElementById('oc_injury').value.trim(),
    region: document.getElementById('oc_region').value.trim(),
    procedure: document.getElementById('oc_procedure').value,
    anesthesia: document.getElementById('oc_anesthesia').value,
    followUp: document.getElementById('oc_followup').value,
    notes: document.getElementById('oc_notes').value.trim(),
    doctorId: CURRENT_USER.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast('Case saved', 'success');
  closeModal();
  renderView('orthopedics');
}
async function orthoViewCase(id) {
  const doc = await db.collection('orthoCases').doc(id).get();
  const x = doc.data();
  const p = CACHE.patients.find(y => y.id === x.patientId);
  const rows = ['mechanism', 'injury', 'region', 'procedure', 'anesthesia', 'followUp', 'notes'].map(k => `<tr><td class="font-medium capitalize">${k}</td><td>${esc(x[k] || '—')}</td></tr>`).join('');
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Ortho Case — ${esc(p ? patientName(p) : '')}</h3>
      <button onclick="closeModal()" class="btn btn-secondary">Close</button>
    </div>
    <table><tbody>${rows}</tbody></table>
  `);
}

// ============================================================
// PAYMENTS MODULE
// ============================================================
// ============================================================
// DELETE PAYMENT (admin only, blocked on locked days)
// ============================================================
async function deletePayment(paymentId) {
  if (CURRENT_USER.role !== 'admin') return toast('Only admins can delete payments', 'error');
  const doc = await db.collection('payments').doc(paymentId).get();
  if (!doc.exists) return toast('Payment not found', 'error');
  const p = doc.data();
  try {
    await assertDayNotLocked(p.date);
  } catch (e) {
    return toast(e.message, 'error');
  }
  const amount = (p.amount || 0).toLocaleString();
  const mode = p.mode || '';
  const pt = CACHE.patients.find(x => x.id === p.patientId);
  const name = pt ? patientName(pt) : p.patientName || '—';
  if (!confirm(`Delete this payment?\n\nPatient: ${name}\nAmount: KES ${amount}\nMode: ${mode}\n\nThis cannot be undone.`)) return;

  // 🔗 If this payment is linked to an invoice, roll back its paid amount
  if (p.invoiceId) {
    try {
      const invRef = db.collection('invoices').doc(p.invoiceId);
      const invDoc = await invRef.get();
      if (invDoc.exists) {
        const inv = invDoc.data();
        const newPaid = Math.max(0, (inv.paid || 0) - (p.amount || 0));
        const newStatus = inv.status === 'cancelled' ? 'cancelled' : newPaid <= 0 ? 'issued' : newPaid >= (inv.total || 0) ? 'paid' : 'partial';
        await invRef.update({
          paid: newPaid,
          status: newStatus,
          lastPaymentDeletedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
      }
    } catch (e) {
      console.error('Failed to roll back invoice:', e);
      toast('Payment deleted, but invoice rollback failed: ' + e.message, 'error');
      renderView('payments');
      return;
    }
  }
  await db.collection('payments').doc(paymentId).delete();
  toast('Payment deleted', 'success');
  renderView('payments');
}
async function viewPayments(c) {
  const today = todayStr();
  const [todaySnap, recentSnap] = await Promise.all([db.collection('payments').where('date', '==', today).get(), db.collection('payments').orderBy('createdAt', 'desc').get()]);
  const todayPays = todaySnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  const byMode = {};
  todayPays.forEach(p => {
    byMode[p.mode] = (byMode[p.mode] || 0) + (p.amount || 0);
  });
  const total = todayPays.reduce((sum, p) => sum + (p.amount || 0), 0);
  const recent = recentSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  const groupedPayments = new Map();
  recent.forEach(payment => {
    let day = typeof payment.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payment.date) ? payment.date : '';
    if (!day) {
      var _payment$createdAt;
      const stamp = (_payment$createdAt = payment.createdAt) !== null && _payment$createdAt !== void 0 && _payment$createdAt.toDate ? payment.createdAt.toDate() : payment.createdAt ? new Date(payment.createdAt) : null;
      day = stamp && !Number.isNaN(stamp.getTime()) ? stamp.toISOString().slice(0, 10) : 'undated';
    }
    if (!groupedPayments.has(day)) groupedPayments.set(day, []);
    groupedPayments.get(day).push(payment);
  });
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4 flex-wrap gap-2">
      <div><h2 class="text-2xl font-bold">Payments</h2><p class="text-sm text-gray-500">Daily totals and payment activity grouped by date.</p></div>
      <button onclick="payNewModal()" class="btn btn-primary">+ Record Payment</button>
    </div>

    <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
      <div class="card p-3"><div class="text-xs text-gray-500">Today Total</div>
        <div class="text-2xl font-bold">KES ${total.toLocaleString()}</div></div>
      ${PAYMENT_MODES.slice(0, 3).map(m => `<div class="card p-3">
        <div class="text-xs text-gray-500">${esc(m)}</div>
        <div class="text-2xl font-bold">KES ${(byMode[m] || 0).toLocaleString()}</div>
      </div>`).join('')}
    </div>

    <div class="card p-4">
      <div class="flex justify-between items-center gap-2 mb-3 flex-wrap">
        <div><h3 class="font-semibold">Payments by date</h3><p class="text-xs text-gray-500">All recorded payments are grouped into daily sections.</p></div>
        <span class="badge bg-blue-50 text-blue-700">${recent.length} payments · ${groupedPayments.size} dates</span>
      </div>
      ${groupedPayments.size ? `<div class="space-y-3">${[...groupedPayments.entries()].map(([day, payments]) => {
    const dayTotal = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const dateLabel = day === 'undated' ? 'Date not recorded' : new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
    return `<details class="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden" ${day === today ? 'open' : ''}>
          <summary class="flex flex-wrap items-center justify-between gap-2 cursor-pointer list-none px-4 py-3 bg-slate-50 hover:bg-teal-50">
            <span class="font-semibold text-slate-800">${esc(dateLabel)}</span>
            <span class="flex items-center gap-3 text-sm"><span class="text-slate-500">${payments.length} ${payments.length === 1 ? 'payment' : 'payments'}</span><b class="text-teal-800">KES ${dayTotal.toLocaleString()}</b></span>
          </summary>
          <div class="overflow-x-auto"><table><thead><tr><th>Time</th><th>Patient</th><th>Mode</th><th>Reference</th><th>Amount</th><th>Actions</th></tr></thead><tbody>
            ${payments.map(p => {
      const patient = CACHE.patients.find(x => x.id === p.patientId);
      return `<tr>
                <td>${fmtDate(p.createdAt)}</td>
                <td>${esc(patient ? patientName(patient) : p.patientName || p.patientId || '—')}</td>
                <td>${esc(p.mode || '—')}</td>
                <td>${esc(p.mpesaCode || p.shaRef || p.receipt || '—')}</td>
                <td><b>KES ${(Number(p.amount) || 0).toLocaleString()}</b></td>
                <td class="whitespace-nowrap"><button onclick="printReceipt('${p.id}')" class="text-blue-700 text-sm">Receipt</button>${CURRENT_USER.role === 'admin' ? `<button onclick="deletePayment('${p.id}')" class="text-red-600 text-sm ml-2">Delete</button>` : ''}</td>
              </tr>`;
    }).join('')}
          </tbody></table></div>
        </details>`;
  }).join('')}</div>` : '<p class="text-gray-500 py-4">No payment records found.</p>'}
    </div>`;
}
function paySelectPatient(pid) {
  payNewModal(pid);
}
function payNewModal(pid) {
  openModal(`
    <h3 class="text-xl font-bold mb-4">Record Payment</h3>
    <div class="mb-3">
      <label class="label">Patient name *</label>
      <input id="pay_patient" class="input" placeholder="${CURRENT_USER.role === 'finance' ? 'Enter patient name' : 'Type name…'}" ${pid ? 'disabled' : ''}>
      ${CURRENT_USER.role === 'finance' ? '<label class="label mt-2">Patient number / reference <input id="pay_patient_ref" class="input" placeholder="Optional"></label>' : ''}
      <div id="pay_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>

    <h4 class="font-semibold text-sm mb-1">Bill items</h4>
    <div id="pay_items" class="space-y-2 mb-2"></div>
    <button onclick="addPayItem()" class="btn btn-secondary text-sm mb-3">+ Add Item</button>

    <div class="bg-gray-50 p-3 rounded mb-3 flex justify-between">
      <b>Total:</b><b id="pay_total">KES 0</b>
    </div>

    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Payment Mode *</label>
        <select id="pay_mode" class="input" onchange="payModeChange()">
          ${PAYMENT_MODES.map(m => `<option>${m}</option>`).join('')}
        </select>
      </div>
      <div><label class="label">Amount Paid *</label><input id="pay_amount" type="number" class="input" oninput="payUpdateTotal()"></div>
      <div id="pay_mpesa_wrap" class="hidden"><label class="label">Mpesa Code</label><input id="pay_mpesa" class="input" placeholder="e.g. QBC123XYZ"></div>
      <div id="pay_sha_wrap" class="hidden col-span-2 grid grid-cols-2 gap-3">
        <div><label class="label">SHA Member No.</label><input id="pay_sha_member" class="input"></div>
        <div><label class="label">SHA Claim Ref</label><input id="pay_sha_ref" class="input"></div>
      </div>
      <div class="col-span-2"><label class="label">Notes</label><input id="pay_notes" class="input"></div>
    </div>

    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="savePayment()" class="btn btn-primary">Save & Print Receipt</button>
    </div>
  `, 'max-w-2xl');
  if (CURRENT_USER.role !== 'finance') patientPicker('pay_patient', () => {});
  if (pid) {
    const p = CACHE.patients.find(x => x.id === pid);
    const inp = document.getElementById('pay_patient');
    if (CURRENT_USER.role === 'finance') {
      inp.dataset.patientId = pid;
      const ref = document.getElementById('pay_patient_ref');
      if (ref) ref.value = pid;
    }
    if (p) {
      inp.value = patientName(p);
      inp.dataset.patientId = pid;
    }
  }
  addPayItem();
  payModeChange();
}
function addPayItem() {
  const wrap = document.getElementById('pay_items');
  const id = 'pi_' + Date.now() + Math.random().toString(36).slice(2, 5);
  wrap.appendChild(el(`<div class="grid grid-cols-12 gap-2" id="${id}">
    <input class="input col-span-6 pay-item-desc" placeholder="Description (e.g. Consultation)">
    <input type="number" class="input col-span-3 pay-item-amt" placeholder="Amount" oninput="payUpdateTotal()">
    <button onclick="document.getElementById('${id}').remove();payUpdateTotal()" class="btn btn-danger col-span-1">×</button>
  </div>`));
}
function payUpdateTotal() {
  const total = [...document.querySelectorAll('.pay-item-amt')].reduce((s, i) => s + (parseFloat(i.value) || 0), 0);
  document.getElementById('pay_total').textContent = 'KES ' + total.toLocaleString();
  const amt = document.getElementById('pay_amount');
  if (!amt.value) amt.value = total;
}
function payModeChange() {
  const m = document.getElementById('pay_mode').value;
  document.getElementById('pay_mpesa_wrap').classList.toggle('hidden', m !== 'Mpesa');
  document.getElementById('pay_sha_wrap').classList.toggle('hidden', m !== 'SHA');
}
async function savePayment() {
  var _document$getElementB32, _document$getElementB33, _document$getElementB34, _document$getElementB35;
  const inp = document.getElementById('pay_patient');
  const isFinance = CURRENT_USER.role === 'finance';
  const selected = selectedPatient('pay_patient');
  const patientNameValue = isFinance ? inp.value.trim() : selected ? patientName(selected) : '';
  const patientId = isFinance ? ((_document$getElementB32 = document.getElementById('pay_patient_ref')) === null || _document$getElementB32 === void 0 ? void 0 : _document$getElementB32.value.trim()) || '' : inp.dataset.patientId;
  if (isFinance ? !patientNameValue : !patientId) return toast(isFinance ? 'Enter patient name' : 'Select patient', 'error');
  // 🔒 Check day lock
  const today = todayStr();
  try {
    const lockDoc = await db.collection('dayLocks').doc(today).get();
    if (lockDoc.exists && lockDoc.data().locked === true) {
      return toast('Today is locked. Contact admin to unlock before recording new payments.', 'error');
    }
  } catch (e) {
    return toast('Could not verify the day lock. Try again before recording payment.', 'error');
  }
  const items = [...document.querySelectorAll('#pay_items > div')].map(r => ({
    desc: r.querySelector('.pay-item-desc').value.trim(),
    amount: parseFloat(r.querySelector('.pay-item-amt').value) || 0
  })).filter(i => i.desc && i.amount);
  const amount = parseFloat(document.getElementById('pay_amount').value) || 0;
  if (!amount) return toast('Enter amount', 'error');
  const mode = document.getElementById('pay_mode').value;
  const receiptNo = 'R' + Date.now().toString().slice(-8);
  const visit = isFinance || !patientId ? null : await getOrCreateTodayVisit(patientId);
  const data = {
    patientId,
    patientName: patientNameValue,
    visitId: (visit === null || visit === void 0 ? void 0 : visit.id) || null,
    date: todayStr(),
    items,
    amount,
    mode,
    receipt: receiptNo,
    mpesaCode: ((_document$getElementB33 = document.getElementById('pay_mpesa')) === null || _document$getElementB33 === void 0 ? void 0 : _document$getElementB33.value.trim()) || '',
    shaMember: ((_document$getElementB34 = document.getElementById('pay_sha_member')) === null || _document$getElementB34 === void 0 ? void 0 : _document$getElementB34.value.trim()) || '',
    shaRef: ((_document$getElementB35 = document.getElementById('pay_sha_ref')) === null || _document$getElementB35 === void 0 ? void 0 : _document$getElementB35.value.trim()) || '',
    notes: document.getElementById('pay_notes').value.trim(),
    receivedBy: CURRENT_USER.uid,
    receivedByName: CURRENT_USER.name || CURRENT_USER.email,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  };
  const ref = await db.collection('payments').add(data);
  toast('Payment recorded', 'success');
  closeModal();
  renderView('payments');
  setTimeout(() => printReceipt(ref.id), 300);
}
async function printReceipt(paymentId) {
  const doc = await db.collection('payments').doc(paymentId).get();
  const p = doc.data();
  const pt = CACHE.patients.find(x => x.id === p.patientId);
  const html = `
    <div id="printArea" style="font-family:monospace;max-width:340px;margin:auto">
      <div class="text-center">
  <img src="logo.png" alt="Logo" style="max-width:240px;max-height:120px;margin-bottom:.5rem">
  <h3 style="margin:0">StraightUpMedical</h3>
  <div style="font-size:12px">Official Receipt</div>
</div>
      <hr>
      <div style="font-size:12px">
        Receipt: <b>${esc(p.receipt)}</b><br>
        Date: ${fmtDate(p.createdAt)}<br>
        Patient: ${esc(pt ? patientName(pt) : p.patientName || '—')}<br>
        Number: ${esc((pt === null || pt === void 0 ? void 0 : pt.number) || p.patientId || '')}<br>
        Mode: <b>${esc(p.mode)}</b>
        ${p.mpesaCode ? `<br>Mpesa: ${esc(p.mpesaCode)}` : ''}
        ${p.shaMember ? `<br>SHA Member: ${esc(p.shaMember)}<br>SHA Ref: ${esc(p.shaRef || '')}` : ''}
      </div>
      <hr>
      <table style="width:100%;font-size:12px">
        <thead><tr><th align="left">Item</th><th align="right">Amount</th></tr></thead>
        <tbody>
          ${(p.items || []).map(i => `<tr><td>${esc(i.desc)}</td><td align="right">${i.amount.toLocaleString()}</td></tr>`).join('')}
        </tbody>
      </table>
      <hr>
      <div style="text-align:right;font-size:14px"><b>Total: KES ${(p.amount || 0).toLocaleString()}</b></div>
      <hr>
      <div style="font-size:11px;text-align:center">Served by ${esc(p.receivedByName || '')}<br>Thank you!</div>
    </div>
    <div class="flex justify-end gap-2 mt-4 no-print">
      <button onclick="printElement('#printArea')" class="btn btn-primary">🖨 Print</button>
      <button onclick="closeModal()" class="btn btn-secondary">Close</button>
    </div>`;
  openModal(html, 'max-w-md');
}
// ============================================================
// PATIENT ID CARD
// ============================================================
async function printPatientCard(patientId) {
  const doc = await db.collection('patients').doc(patientId).get();
  if (!doc.exists) return toast('Patient not found', 'error');
  const p = {
    id: patientId,
    ...doc.data()
  };
  const age = p.dob ? Math.floor((Date.now() - new Date(p.dob)) / 3.154e10) : '';
  const qrData = encodeURIComponent(`StraightUpMedical|${p.number || ''}|${patientName(p)}|${p.phone || ''}`);
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${qrData}`;
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Patient ID Card</h3>
      <div><button onclick="printElement('#printArea')" class="btn btn-primary text-sm">🖨 Print</button>
      <button onclick="closeModal()" class="btn btn-secondary text-sm">Close</button></div>
    </div>

    <div id="printArea" style="font-family:system-ui">
      <div style="width:85mm;height:54mm;border:1px solid #333;border-radius:8px;padding:8px;display:flex;gap:8px;background:#fff">
        <div style="flex:0 0 40mm">
          <img src="logo.png" alt="Logo" style="max-width:35mm;max-height:12mm;display:block;margin-bottom:2mm">
          <div style="font-size:9px;color:#333">
            <div style="font-weight:bold;font-size:11px">${esc(patientName(p))}</div>
            <div>No: <b>${esc(p.number || '—')}</b></div>
            <div>Sex/Age: ${esc(p.gender || '—')} / ${age}</div>
            <div>Blood: <b>${esc(p.bloodGroup || '—')}</b></div>
            <div style="margin-top:2mm">Tel: ${esc(p.phone || '—')}</div>
            <div>Next of kin: ${esc(p.kin || '—')}</div>
            <div style="margin-top:2mm;font-size:8px">Allergies: ${esc((p.allergies || 'None').slice(0, 40))}</div>
          </div>
        </div>
        <div style="flex:1;text-align:center">
          <img src="${qrUrl}" alt="QR" style="width:35mm;height:35mm">
          <div style="font-size:8px;color:#555">Scan at reception</div>
        </div>
      </div>

      <!-- back of card -->
      <div style="width:85mm;height:54mm;border:1px solid #333;border-radius:8px;padding:8px;background:#fff;margin-top:8mm;font-size:9px">
        <div style="text-align:center;font-weight:bold;font-size:11px;margin-bottom:2mm">StraightUpMedical</div>
        <div><b>Chronic:</b> ${esc(p.chronic || 'None recorded')}</div>
        <div style="margin-top:2mm"><b>Address:</b> ${esc(p.address || '—')}</div>
        <div style="margin-top:2mm"><b>Next of kin phone:</b> ${esc(p.kinPhone || '—')}</div>
        <div style="margin-top:3mm;font-size:8px;color:#666">This card remains the property of StraightUpMedical. Report if found.</div>
      </div>
    </div>
  `, 'max-w-md');
}
// ============================================================
// VITALS GRAPH (SVG, no library)
// ============================================================
function drawVitalsChart(containerId, vitals, field, color, label, unit) {
  const points = vitals.filter(v => v[field] && !isNaN(parseFloat(v[field]))).map(v => {
    var _v$createdAt;
    return {
      value: parseFloat(v[field]),
      ts: (_v$createdAt = v.createdAt) !== null && _v$createdAt !== void 0 && _v$createdAt.toDate ? v.createdAt.toDate() : new Date(v.createdAt || 0)
    };
  }).sort((a, b) => a.ts - b.ts);
  const el = document.getElementById(containerId);
  if (!el) return;
  if (points.length < 2) {
    el.innerHTML = `<div class="text-xs text-gray-400 text-center py-4">Need at least 2 readings for a trend chart</div>`;
    return;
  }
  const w = 600,
    h = 140,
    pad = 30;
  const minV = Math.min(...points.map(p => p.value));
  const maxV = Math.max(...points.map(p => p.value));
  const range = maxV - minV || 1;
  const xStep = (w - pad * 2) / (points.length - 1);
  const yScale = v => h - pad - (v - minV) / range * (h - pad * 2);
  const pathD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${pad + i * xStep} ${yScale(p.value)}`).join(' ');
  const dots = points.map((p, i) => `<circle cx="${pad + i * xStep}" cy="${yScale(p.value)}" r="3" fill="${color}"/>`).join('');
  el.innerHTML = `
    <div class="text-xs font-semibold mb-1">${label} (${points.length} readings)</div>
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto">
      <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#ccc"/>
      <line x1="${pad}" y1="${pad}" x2="${pad}" y2="${h - pad}" stroke="#ccc"/>
      <text x="${pad - 5}" y="${pad}" text-anchor="end" font-size="10" fill="#666">${maxV}</text>
      <text x="${pad - 5}" y="${h - pad}" text-anchor="end" font-size="10" fill="#666">${minV}</text>
      <path d="${pathD}" fill="none" stroke="${color}" stroke-width="2"/>
      ${dots}
    </svg>`;
}
// ============================================================
// REPORTS MODULE
// ============================================================
let REPORT_DATE = new Date().toISOString().slice(0, 10);
let REPORT_TAB = 'daily';
async function viewReports(c) {
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4 flex-wrap gap-2">
      <h2 class="text-2xl font-bold">Reports</h2>
      <button onclick="printReportCurrent()" class="btn btn-primary text-sm">🖨 Print</button>
    </div>
    <div class="bg-white border-b mb-4 flex gap-1 overflow-x-auto">
      ${['daily', 'weekly', 'monthly', 'balances', 'dayend'].map(t => `
        <button onclick="reportTab('${t}')" class="px-4 py-2 text-sm whitespace-nowrap ${REPORT_TAB === t ? 'tab-active' : ''}" id="rtab_${t}">
          ${t.charAt(0).toUpperCase() + t.slice(1)}
        </button>
      `).join('')}
    </div>
    <div id="reportBody"></div>`;
  if (REPORT_TAB === 'daily') await renderReportDaily();else if (REPORT_TAB === 'weekly') await renderReportRange(7);else if (REPORT_TAB === 'monthly') await renderReportRange(30);else if (REPORT_TAB === 'dayend') await renderDayEnd();else if (REPORT_TAB === 'balances') await renderBalances();
}
function reportTab(t) {
  REPORT_TAB = t;
  viewReports(document.getElementById('mainContent'));
}
function printReportCurrent() {
  const element = document.getElementById('reportBody');
  if (!element || !element.innerHTML.trim()) return toast('Nothing to print', 'error');
  printElement(element);
}
async function renderReportDaily() {
  const d = REPORT_DATE;
  const [visitsSnap, paysSnap, consSnap, labSnap, rxSnap, vitalsSnap, patsSnap] = await Promise.all([db.collection('visits').where('date', '==', d).get(), db.collection('payments').where('date', '==', d).get(), db.collection('consultations').where('date', '==', d).get(), db.collection('labOrders').where('date', '==', d).get(), db.collection('prescriptions').where('date', '==', d).get(), db.collection('vitals').where('date', '==', d).get(), db.collection('patients').get()]);
  const visits = visitsSnap.docs.map(x => x.data());
  const pays = paysSnap.docs.map(x => x.data());
  const cons = consSnap.docs.map(x => x.data());
  const labs = labSnap.docs.map(x => x.data());
  const rxs = rxSnap.docs.map(x => x.data());
  const vitals = vitalsSnap.docs.map(x => x.data());
  const byMode = {};
  pays.forEach(p => {
    byMode[p.mode] = (byMode[p.mode] || 0) + (p.amount || 0);
  });
  const revenue = pays.reduce((s, p) => s + (p.amount || 0), 0);
  const newRegs = patsSnap.docs.filter(doc => {
    const ts = doc.data().createdAt;
    if (!ts) return false;
    const dt = ts.toDate ? ts.toDate() : new Date(ts);
    return dt.toISOString().slice(0, 10) === d;
  }).length;
  const drugTotals = {};
  rxs.forEach(r => (r.items || []).forEach(i => {
    drugTotals[i.name] = (drugTotals[i.name] || 0) + (i.qty || 0);
  }));
  const drugList = Object.entries(drugTotals).sort((a, b) => b[1] - a[1]);
  const yesterday = new Date(d);
  yesterday.setDate(yesterday.getDate() - 1);
  const tomorrow = new Date(d);
  tomorrow.setDate(tomorrow.getDate() + 1);
  document.getElementById('reportBody').innerHTML = `
    <div class="flex justify-between items-center mb-3 flex-wrap gap-2">
      <div class="flex gap-2">
        <button onclick="reportJump('${yesterday.toISOString().slice(0, 10)}')" class="btn btn-secondary text-sm">← Prev</button>
        <button onclick="reportJump('${todayStr()}')" class="btn btn-secondary text-sm">Today</button>
        <button onclick="reportJump('${tomorrow.toISOString().slice(0, 10)}')" class="btn btn-secondary text-sm">Next →</button>
      </div>
      <input type="date" class="input" style="width:auto" value="${d}" onchange="reportJump(this.value)">
    </div>

    <div class="text-center mb-4">
      <img src="logo.png" alt="Logo" style="max-width:220px;margin:0 auto .5rem auto;display:block">
      <h1 class="text-2xl font-bold">StraightUpMedical</h1>
      <p class="text-sm text-gray-500">Daily Operations Report — ${esc(d)}</p>
    </div>

    <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
      <div class="card p-3"><div class="text-xs text-gray-500">Patients Seen</div><div class="text-2xl font-bold">${visits.length}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Revenue (KES)</div><div class="text-2xl font-bold">${revenue.toLocaleString()}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Consultations</div><div class="text-2xl font-bold">${cons.length}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">New Registrations</div><div class="text-2xl font-bold">${newRegs}</div></div>
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Revenue by Mode</h3>
      ${Object.keys(byMode).length ? `<table><thead><tr><th>Mode</th><th>Amount (KES)</th></tr></thead><tbody>
        ${Object.entries(byMode).map(([m, a]) => `<tr><td>${esc(m)}</td><td><b>${a.toLocaleString()}</b></td></tr>`).join('')}
        <tr style="background:#f9fafb"><td><b>Total</b></td><td><b>${revenue.toLocaleString()}</b></td></tr>
      </tbody></table>` : '<p class="text-gray-400">No payments recorded.</p>'}
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Diagnoses (${cons.length})</h3>
      ${cons.length ? `<table><thead><tr><th>Patient</th><th>Diagnosis</th><th>Treatment</th></tr></thead><tbody>
        ${cons.map(x => {
    const p = CACHE.patients.find(y => y.id === x.patientId);
    return `<tr><td>${esc(p ? patientName(p) : '—')}</td><td>${esc(x.diagnosis || '—')}</td><td class="text-gray-600">${esc((x.treatment || '').slice(0, 80))}</td></tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No consultations.</p>'}
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Lab Orders (${labs.length})</h3>
      ${labs.length ? `<table><thead><tr><th>Patient</th><th>Tests</th><th>Status</th></tr></thead><tbody>
        ${labs.map(x => {
    const p = CACHE.patients.find(y => y.id === x.patientId);
    const color = x.status === 'ready' ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-700';
    return `<tr><td>${esc(p ? patientName(p) : '—')}</td><td>${esc((x.tests || []).map(t => t.name).join(', '))}</td><td><span class="badge ${color}">${esc(x.status)}</span></td></tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No lab orders.</p>'}
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Drugs Dispensed / Prescribed</h3>
      ${drugList.length ? `<table><thead><tr><th>Drug</th><th>Total Qty</th></tr></thead><tbody>
        ${drugList.map(([name, qty]) => `<tr><td>${esc(name)}</td><td><b>${qty}</b></td></tr>`).join('')}
      </tbody></table>` : '<p class="text-gray-400">No prescriptions.</p>'}
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Vitals Recorded</h3>
      <p><b>${vitals.length}</b> triage entries logged today.</p>
    </div>`;
}
async function renderReportRange(days) {
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const start = new Date();
  start.setDate(start.getDate() - (days - 1));
  start.setHours(0, 0, 0, 0);
  const startStr = start.toISOString().slice(0, 10);
  const endStr = end.toISOString().slice(0, 10);
  const [paysSnap, consSnap, patsSnap, labsSnap, rxsSnap] = await Promise.all([db.collection('payments').where('date', '>=', startStr).where('date', '<=', endStr).get(), db.collection('consultations').where('date', '>=', startStr).where('date', '<=', endStr).get(), db.collection('patients').get(), db.collection('labOrders').where('date', '>=', startStr).where('date', '<=', endStr).get(), db.collection('prescriptions').where('date', '>=', startStr).where('date', '<=', endStr).get()]);
  const pays = paysSnap.docs.map(x => x.data());
  const cons = consSnap.docs.map(x => x.data());
  const labs = labsSnap.docs.map(x => x.data());
  const rxs = rxsSnap.docs.map(x => x.data());
  const byMode = {};
  pays.forEach(p => {
    byMode[p.mode] = (byMode[p.mode] || 0) + (p.amount || 0);
  });
  const totalRev = pays.reduce((s, p) => s + (p.amount || 0), 0);

  // revenue by day
  const byDay = {};
  pays.forEach(p => {
    byDay[p.date] = (byDay[p.date] || 0) + (p.amount || 0);
  });
  const dayRows = Object.entries(byDay).sort();

  // top diagnoses
  const dx = {};
  cons.forEach(c => {
    dx[c.diagnosis] = (dx[c.diagnosis] || 0) + 1;
  });
  const dxList = Object.entries(dx).sort((a, b) => b[1] - a[1]).slice(0, 15);

  // top drugs
  const drugT = {};
  rxs.forEach(r => (r.items || []).forEach(i => {
    drugT[i.name] = (drugT[i.name] || 0) + (i.qty || 0);
  }));
  const drugList = Object.entries(drugT).sort((a, b) => b[1] - a[1]).slice(0, 15);
  const newRegs = patsSnap.docs.filter(doc => {
    const ts = doc.data().createdAt;
    if (!ts) return false;
    const dt = ts.toDate ? ts.toDate() : new Date(ts);
    const s = dt.toISOString().slice(0, 10);
    return s >= startStr && s <= endStr;
  }).length;
  document.getElementById('reportBody').innerHTML = `
    <div class="text-center mb-4">
      <img src="logo.png" alt="Logo" style="max-width:220px;margin:0 auto .5rem auto;display:block">
      <h1 class="text-2xl font-bold">StraightUpMedical</h1>
      <p class="text-sm text-gray-500">${days === 7 ? 'Weekly' : 'Monthly'} Report — ${esc(startStr)} to ${esc(endStr)}</p>
    </div>

    <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
      <div class="card p-3"><div class="text-xs text-gray-500">Total Revenue (KES)</div><div class="text-2xl font-bold">${totalRev.toLocaleString()}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Consultations</div><div class="text-2xl font-bold">${cons.length}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Lab Orders</div><div class="text-2xl font-bold">${labs.length}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">New Registrations</div><div class="text-2xl font-bold">${newRegs}</div></div>
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Revenue by Mode</h3>
      ${Object.keys(byMode).length ? `<table><thead><tr><th>Mode</th><th>Amount (KES)</th></tr></thead><tbody>
        ${Object.entries(byMode).map(([m, a]) => `<tr><td>${esc(m)}</td><td><b>${a.toLocaleString()}</b></td></tr>`).join('')}
        <tr style="background:#f9fafb"><td><b>Total</b></td><td><b>${totalRev.toLocaleString()}</b></td></tr>
      </tbody></table>` : '<p class="text-gray-400">No payments.</p>'}
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Revenue by Day</h3>
      ${dayRows.length ? `<table><thead><tr><th>Date</th><th>Amount (KES)</th></tr></thead><tbody>
        ${dayRows.map(([d, a]) => `<tr><td>${esc(d)}</td><td>${a.toLocaleString()}</td></tr>`).join('')}
      </tbody></table>` : '<p class="text-gray-400">No data.</p>'}
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Top Diagnoses</h3>
      ${dxList.length ? `<table><thead><tr><th>Diagnosis</th><th>Count</th></tr></thead><tbody>
        ${dxList.map(([d, n]) => `<tr><td>${esc(d)}</td><td>${n}</td></tr>`).join('')}
      </tbody></table>` : '<p class="text-gray-400">No data.</p>'}
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Top Drugs Dispensed</h3>
      ${drugList.length ? `<table><thead><tr><th>Drug</th><th>Qty</th></tr></thead><tbody>
        ${drugList.map(([d, n]) => `<tr><td>${esc(d)}</td><td>${n}</td></tr>`).join('')}
      </tbody></table>` : '<p class="text-gray-400">No data.</p>'}
    </div>`;
}
async function renderBalances() {
  // Outstanding = patients whose total payments < total billed
  // We compute "billed" from each visit's payments' items.total? Simpler: outstanding = debts collection + manual
  // Here we surface a computed view: for each patient, sum paid; show top unpaid accounts (from bills if you track).
  // Since bills aren't tracked separately, show patients with payments in last 30 days sorted by amount paid ascending.

  const start = new Date();
  start.setDate(start.getDate() - 30);
  const startStr = start.toISOString().slice(0, 10);
  const snap = await db.collection('payments').where('date', '>=', startStr).get();
  const pays = snap.docs.map(x => x.data());
  const byPatient = {};
  pays.forEach(p => {
    byPatient[p.patientId] = byPatient[p.patientId] || {
      paid: 0,
      items: []
    };
    byPatient[p.patientId].paid += p.amount || 0;
    (p.items || []).forEach(i => byPatient[p.patientId].items.push(i));
  });
  const rows = Object.entries(byPatient).map(([pid, v]) => {
    const p = CACHE.patients.find(x => x.id === pid);
    return {
      pid,
      patient: p,
      paid: v.paid
    };
  }).sort((a, b) => a.paid - b.paid);
  document.getElementById('reportBody').innerHTML = `
    <div class="text-center mb-4">
      <img src="logo.png" alt="Logo" style="max-width:220px;margin:0 auto .5rem auto;display:block">
      <h1 class="text-2xl font-bold">StraightUpMedical</h1>
      <p class="text-sm text-gray-500">Outstanding Balances — last 30 days</p>
    </div>

    <div class="card p-4 mb-4 bg-blue-50 border border-blue-200">
      <p class="text-sm">
        <b>How this works:</b> This view lists patients who have had at least one payment in the last 30 days,
        sorted by total paid ascending. Lowest-paid patients are at the top — likely to have balances pending.
        For formal invoice tracking, consider adding a "Bills" module.
      </p>
    </div>

    ${rows.length ? `<div class="card p-4">
      <table><thead><tr>
        <th>Patient</th><th>Number</th><th>Phone</th><th>Total Paid (30d)</th><th></th>
      </tr></thead><tbody>
        ${rows.map(r => {
    var _r$patient, _r$patient2;
    return `<tr>
          <td>${esc(r.patient ? patientName(r.patient) : '—')}</td>
          <td>${esc(((_r$patient = r.patient) === null || _r$patient === void 0 ? void 0 : _r$patient.number) || '')}</td>
          <td>${esc(((_r$patient2 = r.patient) === null || _r$patient2 === void 0 ? void 0 : _r$patient2.phone) || '')}</td>
          <td><b>KES ${r.paid.toLocaleString()}</b></td>
          <td><button onclick="showPatientBalance('${r.pid}')" class="text-blue-600 text-sm">View</button></td>
        </tr>`;
  }).join('')}
      </tbody></table>
    </div>` : '<p class="text-gray-400">No payment activity in last 30 days.</p>'}`;
}
// ============================================================
// DAY-END CASH-UP
// ============================================================
let DAYEND_DATE = todayStr();
async function renderDayEnd() {
  const d = DAYEND_DATE;
  const [paysSnap, visitsSnap, lockDoc] = await Promise.all([db.collection('payments').where('date', '==', d).get(), db.collection('visits').where('date', '==', d).get(), db.collection('dayLocks').doc(d).get()]);
  const pays = paysSnap.docs.map(x => ({
    id: x.id,
    ...x.data()
  })).sort((a, b) => {
    var _a$createdAt2, _b$createdAt2;
    const ta = (_a$createdAt2 = a.createdAt) !== null && _a$createdAt2 !== void 0 && _a$createdAt2.toDate ? a.createdAt.toDate() : new Date(a.createdAt || 0);
    const tb = (_b$createdAt2 = b.createdAt) !== null && _b$createdAt2 !== void 0 && _b$createdAt2.toDate ? b.createdAt.toDate() : new Date(b.createdAt || 0);
    return ta - tb;
  });
  const visits = visitsSnap.docs.map(x => x.data());
  const isLocked = lockDoc.exists && lockDoc.data().locked === true;
  const lockInfo = lockDoc.exists ? lockDoc.data() : null;
  const byMode = {};
  const countMode = {};
  let total = 0;
  pays.forEach(p => {
    const m = p.mode || 'Unknown';
    byMode[m] = (byMode[m] || 0) + (p.amount || 0);
    countMode[m] = (countMode[m] || 0) + 1;
    total += p.amount || 0;
  });
  const yesterday = new Date(d);
  yesterday.setDate(yesterday.getDate() - 1);
  const tomorrow = new Date(d);
  tomorrow.setDate(tomorrow.getDate() + 1);
  document.getElementById('reportBody').innerHTML = `
    <div class="flex justify-between items-center mb-3 flex-wrap gap-2">
      <div class="flex gap-2 items-center flex-wrap">
        <button onclick="dayEndJump('${yesterday.toISOString().slice(0, 10)}')" class="btn btn-secondary text-sm">← Prev</button>
        <button onclick="dayEndJump('${todayStr()}')" class="btn btn-secondary text-sm">Today</button>
        <button onclick="dayEndJump('${tomorrow.toISOString().slice(0, 10)}')" class="btn btn-secondary text-sm">Next →</button>
        ${isLocked ? '<span class="badge bg-red-100 text-red-700">🔒 LOCKED</span>' : '<span class="badge bg-green-100 text-green-700">OPEN</span>'}
      </div>
      <div class="flex gap-2 flex-wrap">
        <input type="date" class="input" style="width:auto" value="${d}" onchange="dayEndJump(this.value)">
        <button onclick="printDayEnd()" class="btn btn-secondary text-sm">🖨 Print</button>
        <button onclick="shareDayEndWhatsApp()" class="btn btn-secondary text-sm" style="background:#25D366;color:#fff">📱 WhatsApp</button>
        ${!isLocked ? `<button onclick="lockDay('${d}')" class="btn btn-primary text-sm">🔒 Close Day</button>` : CURRENT_USER.role === 'admin' ? `<button onclick="unlockDay('${d}')" class="btn btn-danger text-sm">🔓 Unlock Day</button>` : ''}
      </div>
    </div>

    ${lockInfo && lockInfo.locked && lockInfo.lockedByName ? `
      <div class="card p-3 mb-3 bg-red-50 border border-red-200 text-sm">
        <b class="text-red-700">🔒 Day locked</b> by ${esc(lockInfo.lockedByName)}.
        No new payments can be recorded for ${esc(d)}.
      </div>
    ` : ''}

    ${lockInfo && lockInfo.locked === false && lockInfo.unlockedByName ? `
      <div class="card p-3 mb-3 bg-yellow-50 border border-yellow-200 text-sm">
        <b class="text-yellow-800">🔓 Day was locked, then reopened</b> by ${esc(lockInfo.unlockedByName)}.
        Reason: ${esc(lockInfo.unlockReason || '—')}
      </div>
    ` : ''}

    <div id="dayEndBody">
      <div class="text-center mb-4">
        <img src="logo.png" alt="Logo" style="max-width:220px;margin:0 auto .5rem auto;display:block">
        <h1 class="text-2xl font-bold">StraightUpMedical</h1>
        <p class="text-sm text-gray-500">Day-End Cash-Up Report — ${esc(d)}</p>
      </div>

      <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <div class="card p-3"><div class="text-xs text-gray-500">Total Collected</div><div class="text-2xl font-bold">KES ${total.toLocaleString()}</div></div>
        <div class="card p-3"><div class="text-xs text-gray-500">Transactions</div><div class="text-2xl font-bold">${pays.length}</div></div>
        <div class="card p-3"><div class="text-xs text-gray-500">Patients Seen</div><div class="text-2xl font-bold">${visits.length}</div></div>
        <div class="card p-3"><div class="text-xs text-gray-500">Cash on Hand (expected)</div><div class="text-2xl font-bold">KES ${(byMode['Cash'] || 0).toLocaleString()}</div></div>
      </div>

      <div class="card p-4 mb-4">
        <h3 class="font-semibold mb-2">Breakdown by Payment Mode</h3>
        ${Object.keys(byMode).length ? `<table><thead><tr>
          <th>Mode</th><th>Count</th><th>Amount (KES)</th>
        </tr></thead><tbody>
          ${Object.entries(byMode).sort((a, b) => b[1] - a[1]).map(([m, a]) => `<tr>
            <td>${esc(m)}</td><td>${countMode[m]}</td><td><b>${a.toLocaleString()}</b></td>
          </tr>`).join('')}
          <tr style="background:#f9fafb"><td><b>TOTAL</b></td><td><b>${pays.length}</b></td><td><b>${total.toLocaleString()}</b></td></tr>
        </tbody></table>` : '<p class="text-gray-400">No payments recorded for this day.</p>'}
      </div>

      <div class="card p-4 mb-4">
        <h3 class="font-semibold mb-2">Transaction Log (${pays.length})</h3>
        ${pays.length ? `<table><thead><tr>
          <th>Time</th><th>Patient</th><th>Mode</th><th>Ref</th><th>Amount</th>
        </tr></thead><tbody>
          ${pays.map(p => {
    var _p$createdAt;
    const pt = CACHE.patients.find(x => x.id === p.patientId);
    const time = (_p$createdAt = p.createdAt) !== null && _p$createdAt !== void 0 && _p$createdAt.toDate ? p.createdAt.toDate().toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit'
    }) : '';
    return `<tr>
              <td>${esc(time)}</td>
              <td>${esc(pt ? patientName(pt) : p.patientName || '—')}</td>
              <td>${esc(p.mode || '')}</td>
              <td class="text-xs text-gray-600">${esc(p.mpesaCode || p.shaRef || p.receipt || '')}</td>
              <td>KES ${(p.amount || 0).toLocaleString()}</td>
            </tr>`;
  }).join('')}
          <tr style="background:#f9fafb"><td colspan="4"><b>Total</b></td><td><b>KES ${total.toLocaleString()}</b></td></tr>
        </tbody></table>` : '<p class="text-gray-400">No transactions.</p>'}
      </div>

      <div class="card p-4 mb-4">
        <h3 class="font-semibold mb-2">Cash Reconciliation</h3>
        <table><tbody>
          <tr><td>Expected cash on hand</td><td align="right"><b>KES ${(byMode['Cash'] || 0).toLocaleString()}</b></td></tr>
          <tr><td>Actual cash counted</td><td align="right">KES ______________</td></tr>
          <tr><td>Variance</td><td align="right">KES ______________</td></tr>
          <tr><td colspan="2" style="padding-top:1.5rem">
            <div><b>Cashier signature:</b> ____________________   <b>Date:</b> ______________</div>
            <div style="margin-top:1rem"><b>Supervisor signature:</b> ____________________   <b>Date:</b> ______________</div>
          </td></tr>
        </tbody></table>
      </div>
    </div>
  `;
}
function dayEndJump(d) {
  DAYEND_DATE = d;
  renderDayEnd();
}
function printDayEnd() {
  const element = document.getElementById('dayEndBody');
  if (!element) return toast('Nothing to print', 'error');
  printElement('<div style="text-align:center"><img src="logo.png" alt="StraightUpMedical" style="max-width:200px"><h1>StraightUpMedical</h1><p>Day-End Report</p></div>' + element.innerHTML);
}
async function shareDayEndWhatsApp() {
  const d = DAYEND_DATE;
  const snap = await db.collection('payments').where('date', '==', d).get();
  const pays = snap.docs.map(x => x.data());
  const byMode = {};
  let total = 0;
  pays.forEach(p => {
    const m = p.mode || 'Unknown';
    byMode[m] = (byMode[m] || 0) + (p.amount || 0);
    total += p.amount || 0;
  });
  const lines = [];
  lines.push('*StraightUpMedical — Day-End Report*');
  lines.push('📅 ' + d);
  lines.push('');
  lines.push('*TOTALS*');
  Object.entries(byMode).sort((a, b) => b[1] - a[1]).forEach(([m, a]) => {
    lines.push(`${m}: KES ${a.toLocaleString()}`);
  });
  lines.push('—————');
  lines.push(`*TOTAL: KES ${total.toLocaleString()}*`);
  lines.push('');
  lines.push(`Transactions: ${pays.length}`);
  lines.push('');
  lines.push('Signed: ________________');
  const text = lines.join('\n');
  const encoded = encodeURIComponent(text);
  const url = `https://wa.me/?text=${encoded}`;

  // Try native share (mobile) first, then WhatsApp web fallback
  if (navigator.share) {
    try {
      await navigator.share({
        title: 'Day-End Report',
        text
      });
      return;
    } catch (e) {
      // user cancelled or share failed → fall through to WhatsApp
    }
  }
  window.open(url, '_blank');
}
// ============================================================
// DAY LOCK / UNLOCK
// ============================================================
async function isDayLocked(dateStr) {
  const doc = await db.collection('dayLocks').doc(dateStr).get();
  return doc.exists && doc.data().locked === true;
}
// Check if the date of a record is locked (throws if locked)
async function assertDayNotLocked(dateStr) {
  if (!dateStr) return true;
  const doc = await db.collection('dayLocks').doc(dateStr).get();
  if (doc.exists && doc.data().locked === true) {
    throw new Error(`Day ${dateStr} is locked. Ask an admin to unlock before deleting.`);
  }
  return true;
}
async function lockDay(dateStr) {
  if (!confirm(`Lock payments for ${dateStr}?\n\nNo new payments can be recorded for this date until an admin unlocks it.`)) return;
  await db.collection('dayLocks').doc(dateStr).set({
    locked: true,
    lockedAt: firebase.firestore.FieldValue.serverTimestamp(),
    lockedBy: CURRENT_USER.uid,
    lockedByName: CURRENT_USER.name || CURRENT_USER.email
  });
  toast(`Day ${dateStr} locked`, 'success');
  renderDayEnd();
}
async function unlockDay(dateStr) {
  if (CURRENT_USER.role !== 'admin') return toast('Only admins can unlock a day', 'error');
  const reason = prompt(`Unlock ${dateStr}?\n\nEnter reason for audit trail (required):`);
  if (!reason || !reason.trim()) return toast('Unlock cancelled — reason required', 'error');
  await db.collection('dayLocks').doc(dateStr).set({
    locked: false,
    unlockedAt: firebase.firestore.FieldValue.serverTimestamp(),
    unlockedBy: CURRENT_USER.uid,
    unlockedByName: CURRENT_USER.name || CURRENT_USER.email,
    unlockReason: reason.trim()
  });
  toast(`Day ${dateStr} unlocked`, 'success');
  renderDayEnd();
}
async function showPatientBalance(pid) {
  const start = new Date();
  start.setDate(start.getDate() - 30);
  const startStr = start.toISOString().slice(0, 10);
  const snap = await db.collection('payments').where('patientId', '==', pid).get();
  const pays = snap.docs.map(x => x.data()).filter(p => (p.date || '') >= startStr);
  const p = CACHE.patients.find(x => x.id === pid);
  const total = pays.reduce((s, x) => s + (x.amount || 0), 0);
  openModal(`
    <h3 class="text-xl font-bold mb-3">Payment History (30 days) — ${esc(p ? patientName(p) : '')}</h3>
    ${pays.length ? `<table><thead><tr><th>Date</th><th>Mode</th><th>Amount</th><th>Items</th></tr></thead><tbody>
      ${pays.map(x => `<tr>
        <td>${esc(x.date || '')}</td>
        <td>${esc(x.mode || '')}</td>
        <td><b>KES ${(x.amount || 0).toLocaleString()}</b></td>
        <td class="text-xs text-gray-600">${esc((x.items || []).map(i => i.desc).join(', '))}</td>
      </tr>`).join('')}
      <tr style="background:#f9fafb"><td colspan="2"><b>Total</b></td><td colspan="2"><b>KES ${total.toLocaleString()}</b></td></tr>
    </tbody></table>` : '<p class="text-gray-400">No payments in this period.</p>'}
    <div class="flex justify-end mt-3">
      <button onclick="closeModal()" class="btn btn-secondary">Close</button>
    </div>
  `);
}
function reportJump(d) {
  REPORT_DATE = d;
  viewReports(document.getElementById('mainContent'));
}
// ============================================================
// INVOICES MODULE
// ============================================================
let INV_STATUS_FILTER = 'all';
async function viewInvoices(c) {
  const snap = await db.collection('invoices').orderBy('createdAt', 'desc').get();
  const all = snap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  const filtered = INV_STATUS_FILTER === 'all' ? all : all.filter(i => (i.status || 'draft') === INV_STATUS_FILTER);
  const totals = {
    issued: all.filter(i => i.status === 'issued' || i.status === 'partial').reduce((s, i) => s + (i.total || 0), 0),
    outstanding: all.filter(i => i.status === 'issued' || i.status === 'partial').reduce((s, i) => s + Math.max(0, (i.total || 0) - (i.paid || 0)), 0),
    paid: all.filter(i => i.status === 'paid').reduce((s, i) => s + (i.total || 0), 0)
  };
  c.innerHTML = `
    <div class="flex justify-between items-center mb-4 flex-wrap gap-2">
      <h2 class="text-2xl font-bold">Invoices</h2>
      <div class="flex gap-2">
        <button onclick="newInvoiceModal()" class="btn btn-primary">+ New Invoice</button>
      </div>
    </div>

    <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
      <div class="card p-3"><div class="text-xs text-gray-500">Total Invoiced (open)</div><div class="text-xl font-bold">KES ${totals.issued.toLocaleString()}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Outstanding</div><div class="text-xl font-bold text-red-600">KES ${totals.outstanding.toLocaleString()}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Paid (all-time)</div><div class="text-xl font-bold text-green-700">KES ${totals.paid.toLocaleString()}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Invoices</div><div class="text-xl font-bold">${all.length}</div></div>
    </div>

    <div class="card p-4 mb-4">
      <div class="flex gap-2 flex-wrap">
        ${['all', 'draft', 'issued', 'partial', 'paid', 'overdue', 'cancelled'].map(s => `
          <button onclick="invFilter('${s}')" class="px-3 py-1 rounded text-sm ${INV_STATUS_FILTER === s ? 'bg-blue-600 text-white' : 'bg-gray-100'}">
            ${s.charAt(0).toUpperCase() + s.slice(1)}
          </button>
        `).join('')}
      </div>
    </div>

    <div class="card p-4">
      <h3 class="font-semibold mb-2">${INV_STATUS_FILTER === 'all' ? 'All' : INV_STATUS_FILTER.charAt(0).toUpperCase() + INV_STATUS_FILTER.slice(1)} (${filtered.length})</h3>
      ${filtered.length ? `<table><thead><tr>
        <th>Invoice #</th><th>Date</th><th>Patient</th><th>Total</th><th>Paid</th><th>Balance</th><th>Status</th><th></th>
      </tr></thead><tbody>
        ${filtered.map(i => {
    const p = CACHE.patients.find(x => x.id === i.patientId);
    const bal = Math.max(0, (i.total || 0) - (i.paid || 0));
    const statusColor = i.status === 'paid' ? 'bg-green-100 text-green-700' : i.status === 'partial' ? 'bg-yellow-100 text-yellow-700' : i.status === 'issued' ? 'bg-blue-100 text-blue-700' : i.status === 'overdue' ? 'bg-red-100 text-red-700' : i.status === 'cancelled' ? 'bg-gray-200 text-gray-700' : 'bg-gray-100 text-gray-600';
    return `<tr>
            <td><b>${esc(i.number || '—')}</b></td>
            <td>${esc(i.date || '')}</td>
            <td>${esc(p ? patientName(p) : i.patientName || '—')}</td>
            <td>KES ${(i.total || 0).toLocaleString()}</td>
            <td>KES ${(i.paid || 0).toLocaleString()}</td>
            <td class="${bal > 0 ? 'text-red-600 font-bold' : ''}">KES ${bal.toLocaleString()}</td>
            <td><span class="badge ${statusColor}">${esc(i.status || 'draft')}</span></td>
            <td class="whitespace-nowrap">
              <button onclick="invoiceView('${i.id}')" class="text-blue-600 text-sm">Open</button>
            </td>
          </tr>`;
  }).join('')}
      </tbody></table>` : '<p class="text-gray-400">No invoices match this filter.</p>'}
    </div>`;
}
async function viewDailyFinancialReports(container) {
  if (!['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return;
  const snap = await db.collection('dailyFinancialReports').orderBy('date', 'desc').limit(90).get();
  const reports = snap.docs.map(doc => ({
    id: doc.id,
    ...doc.data()
  }));
  container.innerHTML = `
    <header class="dashboard-heading">
      <h2>Daily Financial Reports</h2>
      <p>New reports close at midnight Nairobi time and cover the completed calendar day. Older reports retain their original reporting windows.</p>
    </header>
    <div class="card p-4">
      ${reports.length ? `<div class="overflow-x-auto"><table><thead><tr>
        <th>Date</th><th>Window</th><th>Payments</th><th>Received</th><th>Invoices issued</th><th>Invoiced</th><th>Outstanding</th><th></th>
      </tr></thead><tbody>
        ${reports.map(r => `<tr>
          <td><b>${esc(r.date || r.id)}</b></td>
          <td>${r.windowType === 'midnight' ? 'Midnight–midnight, Nairobi' : '5:00 p.m. previous day–5:00 p.m. report day'}</td>
          <td>${Number(r.paymentCount) || 0}</td>
          <td>KES ${(Number(r.totalReceived) || 0).toLocaleString()}</td>
          <td>${Number(r.invoiceCount) || 0}</td>
          <td>KES ${(Number(r.totalInvoiced) || 0).toLocaleString()}</td>
          <td>KES ${(Number(r.outstandingBalance) || 0).toLocaleString()}</td>
          <td><button onclick="openDailyFinancialReport('${esc(r.id)}')" class="text-blue-700 font-semibold">Open</button></td>
        </tr>`).join('')}
      </tbody></table></div>` : '<p class="text-gray-500">No daily reports have been generated yet. The first midnight report will appear after the scheduled close.</p>'}
    </div>`;
}
async function openDailyFinancialReport(reportId) {
  if (!['admin', 'finance'].includes(CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role)) return;
  const doc = await db.collection('dailyFinancialReports').doc(reportId).get();
  if (!doc.exists) return toast('Report not found', 'error');
  const report = doc.data();
  const money = value => 'KES ' + (Number(value) || 0).toLocaleString();
  let payments = Array.isArray(report.payments) ? report.payments : [];
  let invoices = Array.isArray(report.invoices) ? report.invoices : [];
  if (report.detailStorage === 'subcollections') {
    try {
      const [p, i] = await Promise.all([db.collection('dailyFinancialReports').doc(reportId).collection('payments').get(), db.collection('dailyFinancialReports').doc(reportId).collection('invoices').get()]);
      payments = p.docs.map(doc => doc.data());
      invoices = i.docs.map(doc => doc.data());
    } catch (error) {
      return toast('Report details could not be loaded. Check access and try again.', 'error');
    }
  }
  const c = document.getElementById('mainContent');
  c.innerHTML = `
    <div class="flex justify-between items-center gap-3 flex-wrap mb-4">
      <div><h2 class="text-2xl font-bold">Financial Report — ${esc(report.date || reportId)}</h2>
      <p class="text-sm text-gray-600">${report.windowType === 'midnight' ? 'Midnight to midnight, Nairobi time' : '5:00 p.m. previous day–5:00 p.m. report day, Nairobi time'} · Generated ${esc(fmtDate(report.generatedAt))}</p></div>
      <div class="flex gap-2"><button onclick="renderView('dailyFinancialReports')" class="btn btn-secondary">Back to reports</button>
      <button onclick="printElement('#mainContent')" class="btn btn-primary">Print report</button></div>
    </div>
    <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
      <div class="card p-3"><div class="text-xs text-gray-500">Payments received</div><div class="text-xl font-bold">${money(report.totalReceived)}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Transactions</div><div class="text-xl font-bold">${Number(report.paymentCount) || 0}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Invoices issued</div><div class="text-xl font-bold">${money(report.totalInvoiced)}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Outstanding balance at close</div><div class="text-xl font-bold">${money(report.outstandingBalance)}</div></div>
    </div>
    <div class="card p-4 mb-4"><h3 class="font-semibold mb-2">Payments by method</h3>
      <div class="flex gap-4 flex-wrap">${Object.entries(report.byMode || {}).map(([mode, amount]) => `<span><b>${esc(mode)}:</b> ${money(amount)}</span>`).join('') || '<span class="text-gray-500">No payments recorded</span>'}</div>
    </div>
    <div class="card p-4 mb-4"><h3 class="font-semibold mb-2">Payments (${payments.length})</h3>
      ${payments.length ? `<div class="overflow-x-auto"><table><thead><tr><th>Time</th><th>Patient</th><th>Receipt / reference</th><th>Method</th><th>Received by</th><th>Amount</th></tr></thead><tbody>
      ${payments.map(p => `<tr><td>${esc(fmtDate(p.createdAt))}</td><td>${esc(p.patientName || p.patientId || '—')}</td><td>${esc(p.receipt || p.mpesaCode || p.shaRef || '—')}</td><td>${esc(p.mode || '—')}</td><td>${esc(p.receivedByName || '—')}</td><td><b>${money(p.amount)}</b></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="text-gray-500">No payments in this reporting window.</p>'}
    </div>
    <div class="card p-4"><h3 class="font-semibold mb-2">Invoices issued (${invoices.length})</h3>
      ${invoices.length ? `<div class="overflow-x-auto"><table><thead><tr><th>Invoice</th><th>Patient</th><th>Status</th><th>Total</th><th>Paid</th><th>Balance</th></tr></thead><tbody>
      ${invoices.map(i => `<tr><td>${esc(i.number || '—')}</td><td>${esc(i.patientName || '—')}</td><td>${esc(i.status || '—')}</td><td>${money(i.total)}</td><td>${money(i.paid)}</td><td>${money(Math.max(0, (Number(i.total) || 0) - (Number(i.paid) || 0)))}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="text-gray-500">No invoices were issued in this reporting window.</p>'}
    </div>`;
}
function invFilter(s) {
  INV_STATUS_FILTER = s;
  renderView('invoices');
}
async function nextInvoiceNumber() {
  const year = new Date().getFullYear();
  if (CURRENT_USER.role === 'finance') return `INV-${year}-F${Date.now()}`;
  const ref = db.collection('counters').doc('invoices_' + year);
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const n = snap.exists ? (snap.data().last || 0) + 1 : 1;
    tx.set(ref, {
      last: n
    });
    return `INV-${year}-${String(n).padStart(4, '0')}`;
  });
}
async function newInvoiceModal() {
  if (CURRENT_USER.role !== 'finance') await refreshPatients();
  const today = todayStr();
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 14);
  openModal(`
    <h3 class="text-xl font-bold mb-4">New Invoice (Draft)</h3>

    <div class="mb-3">
      <label class="label">Patient name *</label>
      <input id="inv_patient" class="input" placeholder="${CURRENT_USER.role === 'finance' ? 'Enter patient name' : 'Type name…'}">
      ${CURRENT_USER.role === 'finance' ? '<label class="label mt-2">Patient number / reference <input id="inv_patient_ref" class="input" placeholder="Optional"></label>' : ''}
      <div id="inv_patient_list" class="border rounded mt-1 max-h-40 overflow-y-auto"></div>
    </div>

    <div class="grid grid-cols-3 gap-3 mb-3">
      <div><label class="label">Invoice date</label><input id="inv_date" type="date" class="input" value="${today}"></div>
      <div><label class="label">Due date</label><input id="inv_due" type="date" class="input" value="${dueDate.toISOString().slice(0, 10)}"></div>
      <div><label class="label">Notes</label><input id="inv_notes" class="input"></div>
    </div>

    <h4 class="font-semibold text-sm mb-1 mt-4">Line items</h4>
    <div id="inv_items" class="space-y-2 mb-2"></div>
    <button onclick="addInvItem()" class="btn btn-secondary text-sm mb-3">+ Add Item</button>

    <div class="bg-gray-50 p-3 rounded mb-3 flex justify-end gap-4">
      <span>Total:</span><b id="inv_total">KES 0</b>
    </div>

    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveInvoice('draft')" class="btn btn-secondary">Save as Draft</button>
      <button onclick="saveInvoice('issued')" class="btn btn-primary">Save & Issue</button>
    </div>
  `, 'max-w-3xl');
  if (CURRENT_USER.role !== 'finance') patientPicker('inv_patient', () => {});
  addInvItem();
}
function addInvItem() {
  const wrap = document.getElementById('inv_items');
  const id = 'ii_' + Date.now() + Math.random().toString(36).slice(2, 5);
  wrap.appendChild(el(`<div class="grid grid-cols-12 gap-2" id="${id}">
    <input class="input col-span-6 inv-desc" placeholder="Description (e.g. Consultation, CBC, Amoxicillin)">
    <input type="number" class="input col-span-2 inv-qty" placeholder="Qty" value="1" min="1" oninput="updateInvTotal()">
    <input type="number" class="input col-span-3 inv-price" placeholder="Unit price" oninput="updateInvTotal()">
    <button onclick="document.getElementById('${id}').remove();updateInvTotal()" class="btn btn-danger col-span-1">×</button>
  </div>`));
}
function updateInvTotal() {
  const qtyEls = document.querySelectorAll('.inv-qty');
  const priceEls = document.querySelectorAll('.inv-price');
  let total = 0;
  for (let i = 0; i < qtyEls.length; i++) {
    const q = parseFloat(qtyEls[i].value) || 0;
    const p = parseFloat(priceEls[i].value) || 0;
    total += q * p;
  }
  const totalEl = document.getElementById('inv_total');
  if (totalEl) totalEl.textContent = 'KES ' + total.toLocaleString();
}
async function saveInvoice(status) {
  var _document$getElementB36;
  const inp = document.getElementById('inv_patient');
  const isFinance = CURRENT_USER.role === 'finance';
  const patientId = isFinance ? ((_document$getElementB36 = document.getElementById('inv_patient_ref')) === null || _document$getElementB36 === void 0 ? void 0 : _document$getElementB36.value.trim()) || '' : inp.dataset.patientId;
  const enteredPatientName = inp.value.trim();
  if (isFinance ? !enteredPatientName : !patientId) return toast(isFinance ? 'Enter patient name' : 'Select a patient', 'error');
  const rows = [...document.querySelectorAll('#inv_items > div')];
  const items = rows.map(r => {
    const desc = r.querySelector('.inv-desc').value.trim();
    const qty = parseFloat(r.querySelector('.inv-qty').value) || 0;
    const price = parseFloat(r.querySelector('.inv-price').value) || 0;
    if (!desc || qty <= 0) return null;
    return {
      desc,
      qty,
      price,
      lineTotal: qty * price
    };
  }).filter(Boolean);
  if (!items.length) return toast('Add at least one line item', 'error');
  const total = items.reduce((s, i) => s + i.lineTotal, 0);
  const p = CACHE.patients.find(x => x.id === patientId);
  const number = status === 'issued' ? await nextInvoiceNumber() : '';
  await db.collection('invoices').add({
    number,
    patientId,
    patientName: isFinance ? enteredPatientName : p ? patientName(p) : enteredPatientName,
    date: document.getElementById('inv_date').value,
    dueDate: document.getElementById('inv_due').value,
    notes: document.getElementById('inv_notes').value.trim(),
    items,
    total,
    paid: 0,
    status,
    createdBy: CURRENT_USER.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    issuedAt: status === 'issued' ? firebase.firestore.FieldValue.serverTimestamp() : null,
    issuedBy: status === 'issued' ? CURRENT_USER.uid : null
  });
  toast('Invoice saved', 'success');
  closeModal();
  renderView('invoices');
}
async function invoiceView(id) {
  const doc = await db.collection('invoices').doc(id).get();
  if (!doc.exists) return toast('Invoice not found', 'error');
  const inv = {
    id,
    ...doc.data()
  };
  const p = CACHE.patients.find(x => x.id === inv.patientId);
  const bal = Math.max(0, (inv.total || 0) - (inv.paid || 0));
  const statusColor = inv.status === 'paid' ? 'bg-green-100 text-green-700' : inv.status === 'partial' ? 'bg-yellow-100 text-yellow-700' : inv.status === 'issued' ? 'bg-blue-100 text-blue-700' : inv.status === 'overdue' ? 'bg-red-100 text-red-700' : inv.status === 'cancelled' ? 'bg-gray-200 text-gray-700' : 'bg-gray-100 text-gray-600';
  openModal(`
    <div class="flex justify-between items-start mb-3">
      <div>
        <h3 class="text-xl font-bold">${inv.number ? 'Invoice ' + esc(inv.number) : 'Draft Invoice'}</h3>
        <span class="badge ${statusColor}">${esc(inv.status || 'draft')}</span>
      </div>
      <div class="flex gap-2">
        <button onclick="invoicePrint('${id}')" class="btn btn-secondary text-sm">🖨 Print</button>
        <button onclick="closeModal()" class="btn btn-secondary text-sm">Close</button>
      </div>
    </div>

    <div class="card p-3 mb-3 text-sm">
      <div><b>Patient:</b> ${esc(p ? patientName(p) : inv.patientName || '—')}</div>
      <div><b>Date:</b> ${esc(inv.date || '')} ${inv.dueDate ? `&nbsp;·&nbsp;<b>Due:</b> ${esc(inv.dueDate)}` : ''}</div>
    </div>

    <table class="mb-3"><thead><tr><th>Description</th><th>Qty</th><th>Unit</th><th>Total</th></tr></thead><tbody>
      ${(inv.items || []).map(i => `<tr>
        <td>${esc(i.desc)}</td>
        <td>${i.qty}</td>
        <td>${(i.price || 0).toLocaleString()}</td>
        <td><b>${(i.lineTotal || 0).toLocaleString()}</b></td>
      </tr>`).join('')}
    </tbody></table>

    <div class="bg-gray-50 p-3 rounded mb-3 text-sm">
      <div class="flex justify-between"><span>Total:</span><b>KES ${(inv.total || 0).toLocaleString()}</b></div>
      <div class="flex justify-between"><span>Paid:</span><span>KES ${(inv.paid || 0).toLocaleString()}</span></div>
      <div class="flex justify-between"><span>Balance:</span><b class="text-red-600">KES ${bal.toLocaleString()}</b></div>
    </div>

    ${inv.notes ? `<div class="text-sm text-gray-600 mb-3"><b>Notes:</b> ${esc(inv.notes)}</div>` : ''}

    <div class="flex flex-wrap gap-2 justify-end">
      ${inv.status === 'draft' ? `
        <button onclick="invoiceIssue('${id}')" class="btn btn-primary">Issue Invoice</button>
      ` : ''}
      ${inv.status === 'issued' || inv.status === 'partial' ? `
        <button onclick="invoiceRecordPayment('${id}')" class="btn btn-primary">Record Payment</button>
        <button onclick="invoiceCancel('${id}')" class="btn btn-secondary">Cancel Invoice</button>
      ` : ''}
    </div>
  `, 'max-w-3xl');
}
async function invoiceIssue(id) {
  const doc = await db.collection('invoices').doc(id).get();
  if (!doc.exists) return toast('Not found', 'error');
  const inv = doc.data();
  if (inv.number) return toast('Already issued', 'error');
  const number = await nextInvoiceNumber();
  await db.collection('invoices').doc(id).update({
    number,
    status: 'issued',
    issuedAt: firebase.firestore.FieldValue.serverTimestamp(),
    issuedBy: CURRENT_USER.uid
  });
  toast('Issued ' + number, 'success');
  invoiceView(id);
}
async function invoiceCancel(id) {
  if (!confirm('Cancel this invoice? It will remain in the system but marked cancelled.')) return;
  await db.collection('invoices').doc(id).update({
    status: 'cancelled',
    cancelledAt: firebase.firestore.FieldValue.serverTimestamp(),
    cancelledBy: CURRENT_USER.uid
  });
  toast('Cancelled', 'info');
  invoiceView(id);
}
async function invoiceRecordPayment(id) {
  const doc = await db.collection('invoices').doc(id).get();
  if (!doc.exists) return toast('Not found', 'error');
  const inv = doc.data();
  const bal = Math.max(0, (inv.total || 0) - (inv.paid || 0));
  if (bal <= 0) return toast('Already fully paid', 'info');
  openModal(`
    <h3 class="text-xl font-bold mb-3">Record Payment for ${esc(inv.number || 'invoice')}</h3>
    <div class="bg-gray-50 p-3 rounded mb-3 text-sm">
      <div><b>Total:</b> KES ${(inv.total || 0).toLocaleString()}</div>
      <div><b>Already paid:</b> KES ${(inv.paid || 0).toLocaleString()}</div>
      <div><b>Balance:</b> <span class="text-red-600">KES ${bal.toLocaleString()}</span></div>
    </div>

    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Amount to pay *</label><input id="ipay_amount" type="number" class="input" value="${bal}"></div>
      <div><label class="label">Mode *</label>
        <select id="ipay_mode" class="input" onchange="ipayModeChange()">
          ${PAYMENT_MODES.map(m => `<option>${m}</option>`).join('')}
        </select>
      </div>
      <div id="ipay_mpesa_wrap" class="hidden col-span-2"><label class="label">Mpesa Code</label><input id="ipay_mpesa" class="input" placeholder="e.g. QBC123XYZ"></div>
      <div id="ipay_sha_wrap" class="hidden col-span-2 grid grid-cols-2 gap-3">
        <div><label class="label">SHA Member No.</label><input id="ipay_sha_member" class="input"></div>
        <div><label class="label">SHA Claim Ref</label><input id="ipay_sha_ref" class="input"></div>
      </div>
      <div class="col-span-2"><label class="label">Notes</label><input id="ipay_notes" class="input"></div>
    </div>

    <div class="flex justify-end gap-2 mt-4">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="invoicePaymentConfirm('${id}')" class="btn btn-primary">Record Payment</button>
    </div>
  `, 'max-w-xl');
  ipayModeChange();
}
function ipayModeChange() {
  const m = document.getElementById('ipay_mode').value;
  document.getElementById('ipay_mpesa_wrap').classList.toggle('hidden', m !== 'Mpesa');
  document.getElementById('ipay_sha_wrap').classList.toggle('hidden', m !== 'SHA');
}
async function invoicePaymentConfirm(invoiceId) {
  var _document$getElementB37, _document$getElementB38, _document$getElementB39;
  const invDoc = await db.collection('invoices').doc(invoiceId).get();
  if (!invDoc.exists) return toast('Invoice not found', 'error');
  const inv = invDoc.data();
  // 🔒 Check day lock
  const today = todayStr();
  try {
    const lockDoc = await db.collection('dayLocks').doc(today).get();
    if (lockDoc.exists && lockDoc.data().locked === true) {
      return toast('Today is locked. Contact admin to unlock before recording new payments.', 'error');
    }
  } catch (e) {/* ignore */}
  const amount = parseFloat(document.getElementById('ipay_amount').value) || 0;
  if (amount <= 0) return toast('Enter an amount', 'error');
  const mode = document.getElementById('ipay_mode').value;

  // record into payments collection (unified with the rest of the app)
  const p = CACHE.patients.find(x => x.id === inv.patientId);
  const receiptNo = 'R' + Date.now().toString().slice(-8);
  const visit = CURRENT_USER.role === 'finance' || !inv.patientId ? null : await getOrCreateTodayVisit(inv.patientId);
  await db.collection('payments').add({
    patientId: inv.patientId || '',
    patientName: inv.patientName || '',
    visitId: (visit === null || visit === void 0 ? void 0 : visit.id) || null,
    date: todayStr(),
    items: (inv.items || []).map(i => ({
      desc: i.desc,
      amount: i.lineTotal
    })),
    amount,
    mode,
    receipt: receiptNo,
    invoiceId,
    invoiceNumber: inv.number || '',
    mpesaCode: ((_document$getElementB37 = document.getElementById('ipay_mpesa')) === null || _document$getElementB37 === void 0 ? void 0 : _document$getElementB37.value.trim()) || '',
    shaMember: ((_document$getElementB38 = document.getElementById('ipay_sha_member')) === null || _document$getElementB38 === void 0 ? void 0 : _document$getElementB38.value.trim()) || '',
    shaRef: ((_document$getElementB39 = document.getElementById('ipay_sha_ref')) === null || _document$getElementB39 === void 0 ? void 0 : _document$getElementB39.value.trim()) || '',
    notes: document.getElementById('ipay_notes').value.trim(),
    receivedBy: CURRENT_USER.uid,
    receivedByName: CURRENT_USER.name || CURRENT_USER.email,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });

  // update invoice paid amount + status
  const newPaid = (inv.paid || 0) + amount;
  const newStatus = newPaid >= (inv.total || 0) ? 'paid' : 'partial';
  await db.collection('invoices').doc(invoiceId).update({
    paid: newPaid,
    status: newStatus,
    lastPaymentAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  toast('Payment recorded', 'success');
  closeModal();
  renderView('invoices');
}
async function invoicePrint(id) {
  const doc = await db.collection('invoices').doc(id).get();
  if (!doc.exists) return toast('Not found', 'error');
  const inv = doc.data();
  const p = CACHE.patients.find(x => x.id === inv.patientId);
  const bal = Math.max(0, (inv.total || 0) - (inv.paid || 0));
  openModal(`
    <div class="flex justify-between mb-3">
      <h3 class="text-xl font-bold">Invoice</h3>
      <div><button onclick="printElement('#printArea')" class="btn btn-primary text-sm">🖨 Print</button>
      <button onclick="closeModal()" class="btn btn-secondary text-sm">Close</button></div>
    </div>

    <div id="printArea" style="font-family:system-ui;padding:2rem;max-width:800px;margin:auto">
      <div style="text-align:center;border-bottom:2px solid #333;padding-bottom:.5rem;margin-bottom:1rem">
        <img src="logo.png" alt="Logo" style="max-width:240px;max-height:120px;margin-bottom:.5rem">
        <h1 style="margin:0;font-size:20px">StraightUpMedical</h1>
      </div>

      <table style="width:100%;border:none;margin:1rem 0;font-size:14px">
        <tr>
          <td style="border:none;padding:4px"><b>Invoice #:</b> ${esc(inv.number || 'DRAFT')}</td>
          <td style="border:none;padding:4px;text-align:right"><b>Date:</b> ${esc(inv.date || '')}</td>
        </tr>
        <tr>
          <td style="border:none;padding:4px"><b>Patient:</b> ${esc(p ? patientName(p) : inv.patientName || '—')}</td>
          <td style="border:none;padding:4px;text-align:right"><b>Due:</b> ${esc(inv.dueDate || '')}</td>
        </tr>
        ${p ? `<tr>
          <td style="border:none;padding:4px"><b>Patient No:</b> ${esc(p.number || '')}</td>
          <td style="border:none;padding:4px;text-align:right"><b>Phone:</b> ${esc(p.phone || '')}</td>
        </tr>` : ''}
      </table>

      <table style="width:100%;border-collapse:collapse;margin:1rem 0">
        <thead>
          <tr style="background:#f0f0f0">
            <th style="text-align:left;padding:6px;border-bottom:1px solid #ccc">Description</th>
            <th style="text-align:right;padding:6px;border-bottom:1px solid #ccc">Qty</th>
            <th style="text-align:right;padding:6px;border-bottom:1px solid #ccc">Unit</th>
            <th style="text-align:right;padding:6px;border-bottom:1px solid #ccc">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${(inv.items || []).map(i => `<tr>
            <td style="padding:6px;border-bottom:1px solid #eee">${esc(i.desc)}</td>
            <td style="text-align:right;padding:6px;border-bottom:1px solid #eee">${i.qty}</td>
            <td style="text-align:right;padding:6px;border-bottom:1px solid #eee">${(i.price || 0).toLocaleString()}</td>
            <td style="text-align:right;padding:6px;border-bottom:1px solid #eee"><b>${(i.lineTotal || 0).toLocaleString()}</b></td>
          </tr>`).join('')}
        </tbody>
      </table>

      <table style="width:100%;border:none;margin-top:1rem;font-size:14px">
        <tr><td style="border:none;text-align:right;padding:3px">Total:</td><td style="border:none;text-align:right;padding:3px;width:140px"><b>KES ${(inv.total || 0).toLocaleString()}</b></td></tr>
        <tr><td style="border:none;text-align:right;padding:3px">Paid:</td><td style="border:none;text-align:right;padding:3px">KES ${(inv.paid || 0).toLocaleString()}</td></tr>
        <tr><td style="border:none;text-align:right;padding:3px"><b>Balance Due:</b></td><td style="border:none;text-align:right;padding:3px"><b>KES ${bal.toLocaleString()}</b></td></tr>
      </table>

      ${inv.notes ? `<p style="margin-top:1.5rem;font-size:13px"><b>Notes:</b> ${esc(inv.notes)}</p>` : ''}

      <p style="margin-top:3rem;font-size:12px;color:#666;text-align:center">
        Thank you. Please retain this invoice for your records.
      </p>
    </div>
  `, 'max-w-3xl');
}
// ============================================================
// ADMIN MODULE
// ============================================================
async function viewAdmin(c) {
  const [usersSnap, patSnap, visSnap, paySnap] = await Promise.all([db.collection('users').get(), db.collection('patients').get(), db.collection('visits').get(), db.collection('payments').get()]);
  const users = usersSnap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  const totalRevenue = paySnap.docs.reduce((s, d) => s + (d.data().amount || 0), 0);
  c.innerHTML = `
    <h2 class="text-2xl font-bold mb-4">Admin</h2>

    <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
      <div class="card p-3"><div class="text-xs text-gray-500">Total Patients</div>
        <div class="text-2xl font-bold">${patSnap.size}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Total Visits</div>
        <div class="text-2xl font-bold">${visSnap.size}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Total Revenue</div>
        <div class="text-2xl font-bold">KES ${totalRevenue.toLocaleString()}</div></div>
      <div class="card p-3"><div class="text-xs text-gray-500">Staff Accounts</div>
        <div class="text-2xl font-bold">${users.length}</div></div>
    </div>

    <div class="card p-4 mb-4">
      <h3 class="font-semibold mb-2">Staff & Roles</h3>
      <p class="text-xs text-gray-500 mb-3">To add staff: Firebase Console → Authentication → Users → Add user. Then assign a role here.</p>
      <table><thead><tr><th>Name / Email</th><th>Role</th><th>Change role</th><th>PIN access</th></tr></thead><tbody>
        ${users.map(u => `<tr>
          <td>${esc(u.name || u.email || u.id)}<br><span class="text-xs text-gray-500">${esc(u.email || '')}</span></td>
          <td>${esc(u.role || 'pending')}</td>
          <td>
            <select onchange="changeRole('${u.id}', this.value)" class="input" style="width:auto">
              ${['admin', 'doctor', 'nurse', 'lab', 'radiology', 'radio', 'pharmacy', 'reception', 'cashier', 'finance', 'ortho', 'pending'].map(r => `<option ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}
            </select>
          </td>
          <td>${u.email ? `<div class="flex flex-wrap gap-2"><button onclick="openStaffPinReset('${encodeURIComponent(u.email).replace(/'/g, '%27')}','${encodeURIComponent(u.name || u.email).replace(/'/g, '%27')}')" class="btn btn-secondary text-sm">Reset PIN</button><button onclick="approveStaffDevice('${u.id}','${encodeURIComponent(u.name || u.email).replace(/'/g, '%27')}')" class="btn btn-secondary text-sm">Approve device</button></div>` : '—'}</td>
        </tr>`).join('')}
      </tbody></table>
    </div>

    <div class="card p-4">
      <h3 class="font-semibold mb-2">Catalogs</h3>
      <div class="flex flex-wrap gap-2">
        <button onclick="manageDrugCatalog()" class="btn btn-secondary">💊 Drug Catalog</button>
        <button onclick="manageLabCatalog()" class="btn btn-secondary">🔬 Lab Tests</button>
        <button onclick="manageRadCatalog()" class="btn btn-secondary">🩻 Radiology Tests</button>
      </div>
    </div>`;
}
async function changeRole(uid, role) {
  if ((CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) !== 'admin') return toast('Only admins can change staff roles', 'error');
  await db.collection('users').doc(uid).update({
    role
  });
  toast('Role updated', 'success');
}
function openStaffPinReset(encodedEmail, encodedName) {
  if ((CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) !== 'admin') return toast('Only admins can reset staff PINs', 'error');
  const email = decodeURIComponent(encodedEmail);
  const name = decodeURIComponent(encodedName);
  openModal(`
    <h3 class="text-xl font-bold mb-2">Reset staff PIN</h3>
    <p class="text-sm text-gray-600 mb-4">Set a new 4-digit PIN for <b>${esc(name)}</b> (${esc(email)}). The old PIN is not needed.</p>
    <label class="block text-sm font-medium mb-1" for="staffPinNew">New PIN</label>
    <input id="staffPinNew" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" class="input mb-3" placeholder="4 digits">
    <label class="block text-sm font-medium mb-1" for="staffPinConfirm">Confirm new PIN</label>
    <input id="staffPinConfirm" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" class="input mb-4" placeholder="Enter it again">
    <div class="flex justify-end gap-2">
      <button onclick="closeModal()" class="btn btn-secondary">Cancel</button>
      <button onclick="saveStaffPinReset('${encodeURIComponent(email)}')" class="btn btn-primary">Save new PIN</button>
    </div>`, 'max-w-md');
}
async function approveStaffDevice(uid, encodedName) {
  if ((CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) !== 'admin') return toast('Only admins can approve staff devices', 'error');
  const name = decodeURIComponent(encodedName);
  const code = (prompt('Enter the 16-character device pairing code for ' + name) || '').trim().toLowerCase();
  if (!/^[a-f0-9]{16}$/.test(code)) return;
  try {
    await staffAuthRequest('/admin/approve', {
      uid,
      code
    }, true);
    toast('Device approved for this staff account.', 'success');
  } catch (error) {
    console.error('Staff device approval failed:', error);
    toast(error.message || 'Could not approve this device.', 'error');
  }
}
async function saveStaffPinReset(encodedEmail) {
  var _document$getElementB40, _document$getElementB41;
  if ((CURRENT_USER === null || CURRENT_USER === void 0 ? void 0 : CURRENT_USER.role) !== 'admin') return toast('Only admins can reset staff PINs', 'error');
  const email = decodeURIComponent(encodedEmail);
  const pin = ((_document$getElementB40 = document.getElementById('staffPinNew')) === null || _document$getElementB40 === void 0 ? void 0 : _document$getElementB40.value) || '';
  const confirmPin = ((_document$getElementB41 = document.getElementById('staffPinConfirm')) === null || _document$getElementB41 === void 0 ? void 0 : _document$getElementB41.value) || '';
  if (!/^\d{4}$/.test(pin)) return toast('Enter a 4-digit PIN', 'error');
  if (pin !== confirmPin) return toast('The PINs do not match', 'error');
  const legacyPin = await db.collection('pinCodes').doc(pin).get();
  if (legacyPin.exists) return toast('That PIN is already assigned to a PIN-login account. Choose another.', 'error');
  try {
    const matches = await db.collection('users').where('email', '==', email).get();
    const staff = matches.docs.find(doc => /^[A-Za-z0-9_-]{1,128}$/.test(doc.id) && String(doc.data().role || '').toLowerCase() !== 'pending');
    if (!staff) return toast('Could not find an active staff profile for this account', 'error');
    await staffAuthRequest('/admin/staff', {
      uid: staff.id,
      pin
    }, true);
    closeModal();
    toast('PIN set. The staff member can sign in after their device is approved.', 'success');
  } catch (error) {
    console.error('Staff PIN reset failed:', error);
    toast(error.message || 'Could not set PIN. Check your admin access and connection.', 'error');
  }
}
// ============================================================
// AUTO-LOGOUT AFTER INACTIVITY
// ============================================================
const IDLE_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes
let _idleTimer = null;
function _resetIdleTimer() {
  if (!CURRENT_USER) return;
  clearTimeout(_idleTimer);
  _idleTimer = setTimeout(() => {
    if (!CURRENT_USER) return;
    toast('Logged out after 15 minutes of inactivity', 'info');
    auth.signOut();
  }, IDLE_TIMEOUT_MS);
}
['mousemove', 'keydown', 'click', 'touchstart', 'scroll'].forEach(evt => document.addEventListener(evt, _resetIdleTimer, true));
// reset when user logs in (hook into existing onAuthStateChanged indirectly)
setInterval(() => {
  if (CURRENT_USER) _resetIdleTimer();
}, 60000);
window.clinicPinSignIn = performPinSignIn;
function scrollToPediatricSection() { var section = document.getElementById('pharmacyPediatricSection'); if (section) { try { section.scrollIntoView({behavior:'smooth',block:'start'}); } catch (error) { section.scrollIntoView(); } } }
