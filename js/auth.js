import { auth, db } from './firebase-config.js';
import {
    createUserWithEmailAndPassword, GoogleAuthProvider, onAuthStateChanged,
    sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword,
    signInWithPopup, signOut, updateProfile,
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import { doc, getDoc, serverTimestamp, setDoc } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

const googleProvider = new GoogleAuthProvider();
let isRegistering = false;
let isSigningInWithPassword = false;
let isResendingVerification = false;
let pendingVerificationCredentials = null;

function verificationActionSettings() {
    return { url: `${window.location.origin}/login.html`, handleCodeInApp: false };
}

export async function signIn(email, password) {
    try { return await signInWithEmailAndPassword(auth, email.trim(), password); }
    catch (error) { console.error('Firebase sign-in failed:', error); throw error; }
}

export async function signInWithGoogle({
    role = 'customer', privacyConsent = false, fullName = '', phone = '',
    barangay = '', streetAddress = '',
} = {}) {
    if (!['customer', 'provider'].includes(role)) throw new Error('Choose a valid account type.');
    const cleanBarangay = String(barangay || '').trim();
    const cleanStreetAddress = String(streetAddress || '').trim();
    if (role === 'provider' && !cleanBarangay) {
        throw new Error('Select your barangay before registering as a provider.');
    }
    try {
        const result = await signInWithPopup(auth, googleProvider);
        const user = result.user;
        if (!user.email) throw new Error('Google did not return an email address for this account.');
        const profileRef = doc(db, 'users', user.uid);
        const profileSnapshot = await getDoc(profileRef);
        let profileData;
        if (!profileSnapshot.exists()) {
            const accountName = user.displayName || String(fullName || '').trim() || 'Google User';
            const location = cleanBarangay
                ? [cleanStreetAddress, cleanBarangay, 'San Jose', 'Occidental Mindoro'].filter(Boolean).join(', ')
                : '';
            profileData = {
                uid: user.uid,
                full_name: accountName,
                fullName: accountName,
                email: user.email,
                role,
                phone: String(phone || '').trim() || user.phoneNumber || null,
                barangay: role === 'provider' ? cleanBarangay : null,
                streetAddress: cleanStreetAddress || null,
                location: location || null,
                photoURL: user.photoURL || '',
                createdAt: serverTimestamp(),
                ...(privacyConsent ? {
                    privacyConsent: true,
                    privacyNoticeVersion: '2026-11-07',
                    privacyConsentAt: serverTimestamp(),
                } : {}),
            };
            await setDoc(profileRef, profileData);
        } else {
            profileData = profileSnapshot.data();
        }
        if (privacyConsent && profileSnapshot.exists()) {
            await setDoc(profileRef, {
                privacyConsent: true,
                privacyNoticeVersion: '2026-11-07',
                privacyConsentAt: serverTimestamp(),
            }, { merge: true });
        }

        // Keep provider summary documents available for provider listings and map views.
        const finalRole = profileData.role === 'provider' ? 'provider' : 'customer';
        if (finalRole === 'provider') {
            const providerRef = doc(db, 'providers', user.uid);
            const providerSnapshot = await getDoc(providerRef);
            if (!providerSnapshot.exists()) {
                const providerName = profileData.fullName || user.displayName || 'Service Provider';
                const providerBarangay = String(profileData.barangay || cleanBarangay).trim();
                const providerLocation = String(profileData.location || (providerBarangay
                    ? [cleanStreetAddress, providerBarangay, 'San Jose', 'Occidental Mindoro'].filter(Boolean).join(', ')
                    : '')).trim();
                await setDoc(providerRef, {
                    userId: user.uid,
                    providerId: user.uid,
                    name: providerName,
                    fullName: providerName,
                    location: providerLocation,
                    barangay: providerBarangay,
                    photoURL: profileData.photoURL || user.photoURL || '',
                    updatedAt: serverTimestamp(),
                });
            }
        }
        return { user, role: finalRole };
    } catch (error) {
        console.error('Google sign-in failed:', error);
        throw error;
    }
}

export async function signUp({ email, password, fullName, role = 'customer', phone = '', barangay = '', streetAddress = '', location = '', privacyConsent = false }) {
    if (!['customer', 'provider'].includes(role)) throw new Error('Choose a valid account type.');
    if (privacyConsent !== true) throw new Error('Please agree to the Privacy Policy before creating your account.');
    const cleanBarangay = barangay.trim();
    const cleanStreetAddress = streetAddress.trim();
    const completeLocation = cleanBarangay
        ? [cleanStreetAddress, cleanBarangay, 'San Jose', 'Occidental Mindoro'].filter(Boolean).join(', ')
        : location.trim();
    let credential;
    let profileSaved = false;
    try {
        credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await updateProfile(credential.user, { displayName: fullName.trim() });
        const completeName = fullName.trim();
        const normalizedEmail = credential.user.email;
        await setDoc(doc(db, 'users', credential.user.uid), {
            uid: credential.user.uid,
            fullName: completeName, email: normalizedEmail,
            role, phone: phone.trim() || null,
            barangay: cleanBarangay || null,
            streetAddress: cleanStreetAddress || null,
            location: completeLocation || null,
            privacyConsent: true,
            privacyNoticeVersion: '2026-11-07',
            privacyConsentAt: serverTimestamp(),
            createdAt: serverTimestamp(),
        });
        if (role === 'provider') {
            await setDoc(doc(db, 'providers', credential.user.uid), {
                userId: credential.user.uid,
                providerId: credential.user.uid,
                name: completeName,
                fullName: completeName,
                location: completeLocation || '',
                barangay: cleanBarangay,
                photoURL: credential.user.photoURL || '',
                updatedAt: serverTimestamp(),
            });
        }
        profileSaved = true;
        await sendEmailVerification(credential.user, verificationActionSettings());
        await signOut(auth);
        return credential.user;
    } catch (error) {
        if (credential?.user) {
            if (!profileSaved) {
                await deletePartialAccount(credential.user);
            }
            if (auth.currentUser?.uid === credential.user.uid) {
                try { await signOut(auth); } catch (signOutError) { console.error('Could not sign out after registration:', signOutError); }
            }
        }
        console.error('Firebase registration failed:', error);
        throw error;
    }
}

async function deletePartialAccount(user) {
    try { await user.delete(); } catch (cleanupError) { console.error('Could not clean up incomplete account:', cleanupError); }
}

export function observeAuth(callback, onError = console.error) {
    return onAuthStateChanged(auth, callback, onError);
}

export async function signOutUser() {
    try { await signOut(auth); } catch (error) { console.error('Firebase sign-out failed:', error); throw error; }
}

function friendlyError(error) {
    const known = {
        'auth/invalid-credential': 'Invalid email or password.',
        'auth/user-not-found': 'No account was found for that email.',
        'auth/email-already-in-use': 'Email already registered.',
        'auth/weak-password': 'Password must be at least 6 characters.',
        'auth/invalid-email': 'Enter a valid email address.',
        'auth/too-many-requests': 'Too many attempts. Wait a little while, then try again.',
        'auth/network-request-failed': 'A network error interrupted the request. Check your connection and try again.',
        'auth/popup-closed-by-user': 'Google sign-in was canceled. Please try again.',
        'auth/popup-blocked': 'Your browser blocked the Google sign-in window. Allow pop-ups and try again.',
        'auth/account-exists-with-different-credential': 'An account already exists with this email. Sign in using your original method.',
        'permission-denied': 'Your account was created but its profile could not be saved. Contact support.',
    };
    return known[error.code] || error.message || 'Unable to complete the request. Please try again.';
}

function showFormError(form, message) {
    let status = form.querySelector('[data-auth-status]');
    if (!status) {
        status = document.createElement('div');
        status.dataset.authStatus = '';
        status.className = 'alert alert-error';
        status.setAttribute('role', 'alert');
        status.setAttribute('aria-live', 'assertive');
        form.prepend(status);
    }
    status.textContent = message;
}

function setVerificationStatus(element, message, state = 'success') {
    if (!element) return;
    element.textContent = message;
    element.className = `verification-status ${state}`;
    element.hidden = false;
}

async function resendVerificationLink(email, password, status, button) {
    if (!email || !password) {
        setVerificationStatus(status, 'Enter your email and password first, then try again.', 'error');
        return;
    }
    isResendingVerification = true;
    if (button) {
        button.disabled = true;
        button.textContent = 'Sending…';
    }
    if (status) status.hidden = true;
    let message = '';
    let state = 'success';
    try {
        const { user } = await signInWithEmailAndPassword(auth, email.trim(), password);
        if (user.emailVerified) {
            message = 'This email is already verified. You can log in now.';
        } else {
            await sendEmailVerification(user, verificationActionSettings());
            message = 'Verification link sent. Check your inbox and Spam/Junk folder.';
        }
    } catch (error) {
        console.error('Unable to resend verification email:', error);
        message = friendlyError(error);
        state = 'error';
    } finally {
        if (auth.currentUser) {
            try { await signOut(auth); }
            catch (error) { console.error('Unable to sign out after resending verification:', error); }
        }
        isResendingVerification = false;
        if (button) {
            button.disabled = false;
            button.textContent = button.dataset.defaultText || 'Resend Verification Link';
        }
        setVerificationStatus(status, message, state);
    }
}

const loginForm = document.getElementById('loginForm');
const unverifiedEmailAlert = document.getElementById('unverified-email-alert');
const loginVerificationStatus = document.getElementById('login-verification-status');
const loginResendButton = document.getElementById('login-resend-verify-btn');
if (new URLSearchParams(window.location.search).get('unverified') === '1' && unverifiedEmailAlert) {
    unverifiedEmailAlert.hidden = false;
}
loginResendButton?.addEventListener('click', () => resendVerificationLink(
    loginForm?.elements.email?.value.trim() || '',
    loginForm?.elements.password?.value || '',
    loginVerificationStatus,
    loginResendButton,
));
if (loginForm) loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = loginForm.querySelector('[type="submit"]'); button.disabled = true;
    isSigningInWithPassword = true;
    try {
        const credential = await signIn(loginForm.elements.email.value, loginForm.elements.password.value);
        if (!credential.user.emailVerified) {
            await signOut(auth);
            if (unverifiedEmailAlert) unverifiedEmailAlert.hidden = false;
            if (loginVerificationStatus) loginVerificationStatus.hidden = true;
            return;
        }
        window.location.assign('index.html');
    } catch (error) { showFormError(loginForm, friendlyError(error)); }
    finally { isSigningInWithPassword = false; button.disabled = false; }
});

const forgotPasswordModal = document.getElementById('forgot-password-modal');
const forgotPasswordTrigger = document.getElementById('open-forgot-password-btn');
const resetPasswordForm = document.getElementById('password-reset-form');
const resetEmailInput = document.getElementById('reset-email');
const resetStatus = document.getElementById('password-reset-status');
const sendResetButton = document.getElementById('send-password-reset-btn');
let forgotPasswordReturnFocus = null;

function closeForgotPasswordModal() {
    if (!forgotPasswordModal) return;
    forgotPasswordModal.hidden = true;
    forgotPasswordModal.classList.add('hidden');
    forgotPasswordReturnFocus?.focus?.();
}

function openForgotPasswordModal() {
    if (!forgotPasswordModal) return;
    forgotPasswordReturnFocus = forgotPasswordTrigger;
    if (resetEmailInput && loginForm?.elements.email?.value.trim()) {
        resetEmailInput.value = loginForm.elements.email.value.trim();
    }
    forgotPasswordModal.hidden = false;
    forgotPasswordModal.classList.remove('hidden');
    resetStatus?.setAttribute('hidden', '');
    resetEmailInput?.focus();
}

forgotPasswordTrigger?.addEventListener('click', openForgotPasswordModal);
document.getElementById('close-forgot-password-btn')?.addEventListener('click', closeForgotPasswordModal);
document.getElementById('cancel-forgot-password-btn')?.addEventListener('click', closeForgotPasswordModal);
forgotPasswordModal?.addEventListener('click', (event) => {
    if (event.target === forgotPasswordModal) closeForgotPasswordModal();
});
document.addEventListener('keydown', (event) => {
    if (!forgotPasswordModal || forgotPasswordModal.hidden) return;
    if (event.key === 'Escape') closeForgotPasswordModal();
    if (event.key === 'Tab') {
        const focusable = [...forgotPasswordModal.querySelectorAll('button:not([disabled]), input:not([disabled])')];
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }
});

resetPasswordForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = resetEmailInput?.value.trim() || '';
    if (!email || !resetEmailInput?.checkValidity()) {
        resetEmailInput?.reportValidity();
        return;
    }

    sendResetButton.disabled = true;
    sendResetButton.textContent = 'Sending…';
    resetStatus.hidden = true;
    resetStatus.textContent = '';
    resetStatus.className = 'password-reset-status';
    try {
        await sendPasswordResetEmail(auth, email);
        resetStatus.textContent = 'If an account exists for this email, a password reset link has been sent. Check your inbox and spam folder.';
        resetStatus.classList.add('success');
        resetStatus.hidden = false;
        sendResetButton.textContent = 'Email Sent';
    } catch (error) {
        console.error('Password reset email could not be sent:', error);
        const messages = {
            'auth/invalid-email': 'Enter a valid email address and try again.',
            'auth/too-many-requests': 'Too many reset attempts. Wait a little while, then try again.',
            'auth/network-request-failed': 'A network error interrupted the request. Check your connection and try again.',
        };
        resetStatus.textContent = messages[error.code] || 'We could not send the reset email. Please try again shortly.';
        resetStatus.classList.add('error');
        resetStatus.hidden = false;
        sendResetButton.textContent = 'Send Reset Link';
    } finally {
        sendResetButton.disabled = false;
    }
});

const registrationForm = document.getElementById('registerForm');
const verifyEmailModal = document.getElementById('verify-email-modal');
const verifyEmailAddress = document.getElementById('verify-email-address');
const verifyEmailStatus = document.getElementById('verify-email-status');
const registerResendButton = document.getElementById('register-resend-verify-btn');

function openVerifyEmailModal(email, password) {
    pendingVerificationCredentials = { email, password };
    if (verifyEmailAddress) verifyEmailAddress.textContent = email;
    if (verifyEmailStatus) verifyEmailStatus.hidden = true;
    if (!verifyEmailModal) return;
    verifyEmailModal.hidden = false;
    verifyEmailModal.classList.remove('hidden');
    verifyEmailModal.setAttribute('aria-hidden', 'false');
    registerResendButton?.focus();
}

function closeVerifyEmailModal() {
    if (!verifyEmailModal) return;
    verifyEmailModal.hidden = true;
    verifyEmailModal.classList.add('hidden');
    verifyEmailModal.setAttribute('aria-hidden', 'true');
    pendingVerificationCredentials = null;
}

registerResendButton?.addEventListener('click', () => {
    if (!pendingVerificationCredentials) return;
    resendVerificationLink(
        pendingVerificationCredentials.email,
        pendingVerificationCredentials.password,
        verifyEmailStatus,
        registerResendButton,
    );
});
document.getElementById('close-verify-email-btn')?.addEventListener('click', closeVerifyEmailModal);
verifyEmailModal?.addEventListener('click', (event) => {
    if (event.target === verifyEmailModal) closeVerifyEmailModal();
});
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && verifyEmailModal && !verifyEmailModal.hidden) closeVerifyEmailModal();
});
document.getElementById('verify-email-go-login-btn')?.addEventListener('click', () => {
    window.location.assign('login.html');
});

if (registrationForm) registrationForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(registrationForm);
    const consentCheckbox = document.getElementById('privacy-consent-checkbox');
    const consentError = document.getElementById('privacy-consent-error');
    if (!consentCheckbox?.checked) {
        if (consentError) consentError.hidden = false;
        consentCheckbox?.focus();
        return;
    }
    if (consentError) consentError.hidden = true;
    if (data.get('password') !== data.get('confirm_password')) { showFormError(registrationForm, 'Passwords do not match.'); return; }
    const button = registrationForm.querySelector('[type="submit"]'); button.disabled = true;
    isRegistering = true;
    try {
        const email = String(data.get('email') || '').trim();
        const password = String(data.get('password') || '');
        await signUp({
            email, password, fullName: data.get('full_name'),
            role: data.get('role'), phone: data.get('phone') || '',
            barangay: data.get('barangay') || '', streetAddress: data.get('street_address') || '',
            privacyConsent: true,
        });
        openVerifyEmailModal(email, password);
    } catch (error) { showFormError(registrationForm, friendlyError(error)); }
    finally { isRegistering = false; button.disabled = false; }
});

const googleAuthButton = document.getElementById('google-auth-btn');
if (googleAuthButton) googleAuthButton.addEventListener('click', async () => {
    const form = loginForm || registrationForm;
    const consentCheckbox = document.getElementById('privacy-consent-checkbox');
    const consentError = document.getElementById('privacy-consent-error');
    if (consentCheckbox && !consentCheckbox.checked) {
        if (consentError) consentError.hidden = false;
        consentCheckbox.focus();
        return;
    }
    if (consentError) consentError.hidden = true;

    const selectedRole = registrationForm?.elements.role?.value || 'customer';
    const providerBarangay = registrationForm?.elements.barangay?.value?.trim() || '';
    if (registrationForm && selectedRole === 'provider' && !providerBarangay) {
        const barangayInput = registrationForm.elements.barangay;
        barangayInput?.focus();
        showFormError(registrationForm, 'Choose your barangay before continuing with Google as a provider.');
        return;
    }

    googleAuthButton.disabled = true;
    try {
        const { role } = await signInWithGoogle({
            role: selectedRole,
            fullName: registrationForm?.elements.full_name?.value || '',
            phone: registrationForm?.elements.phone?.value || '',
            barangay: providerBarangay,
            streetAddress: registrationForm?.elements.street_address?.value || '',
            privacyConsent: Boolean(consentCheckbox?.checked),
        });
        window.location.assign(role === 'provider' ? 'provider-dashboard.html' : 'index.html');
    } catch (error) {
        if (error.code === 'auth/popup-closed-by-user') {
            alert('Google sign-in was closed before it could finish. Please try again.');
        } else if (error.code !== 'auth/cancelled-popup-request') {
            showFormError(form, friendlyError(error));
        }
    } finally {
        googleAuthButton.disabled = false;
    }
});

// Registration privacy notice: require an explicit checkbox before either
// email/password registration or Google account creation can proceed.
const privacyCheckbox = document.getElementById('privacy-consent-checkbox');
const privacyModal = document.getElementById('privacy-policy-modal');
const openPrivacyButton = document.getElementById('open-privacy-modal-btn');
const closePrivacyButton = document.getElementById('close-privacy-modal-btn');
const acceptPrivacyButton = document.getElementById('accept-privacy-btn');
let privacyReturnFocus = null;

if (privacyCheckbox) {
    privacyCheckbox.addEventListener('invalid', () => {
        const consentError = document.getElementById('privacy-consent-error');
        if (consentError) consentError.hidden = false;
    });
    privacyCheckbox.addEventListener('change', () => {
        if (privacyCheckbox.checked) {
            const consentError = document.getElementById('privacy-consent-error');
            if (consentError) consentError.hidden = true;
        }
    });
}

if (privacyModal) {
    const privacyCard = privacyModal.querySelector('.modal-card');
    const closePrivacyModal = () => {
        privacyModal.classList.add('hidden');
        privacyModal.setAttribute('aria-hidden', 'true');
        privacyReturnFocus?.focus?.();
    };
    const openPrivacyModal = (trigger) => {
        privacyReturnFocus = trigger;
        privacyModal.classList.remove('hidden');
        privacyModal.setAttribute('aria-hidden', 'false');
        closePrivacyButton?.focus();
    };

    openPrivacyButton?.addEventListener('click', (event) => {
        event.preventDefault();
        openPrivacyModal(openPrivacyButton);
    });
    closePrivacyButton?.addEventListener('click', closePrivacyModal);
    privacyModal.addEventListener('click', (event) => {
        if (event.target === privacyModal) closePrivacyModal();
    });
    acceptPrivacyButton?.addEventListener('click', () => {
        if (privacyCheckbox) {
            privacyCheckbox.checked = true;
            privacyCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const consentError = document.getElementById('privacy-consent-error');
        if (consentError) consentError.hidden = true;
        closePrivacyModal();
    });
    document.addEventListener('keydown', (event) => {
        if (privacyModal.classList.contains('hidden')) return;
        if (event.key === 'Escape') {
            closePrivacyModal();
            return;
        }
        if (event.key === 'Tab' && privacyCard) {
            const focusable = [...privacyCard.querySelectorAll('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')];
            if (!focusable.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }
    });
}

// Keep navigation and role-specific areas in sync with Firebase Auth state.
function isProtectedAuthPage() {
    const page = window.location.pathname.split('/').pop().toLowerCase();
    return ['dashboard.html', 'provider-dashboard.html', 'bookings.html', 'profile.html', 'my-services.html'].includes(page);
}

onAuthStateChanged(auth, async (user) => {
    if (isRegistering || isSigningInWithPassword || isResendingVerification) return;
    if (user && !user.emailVerified && user.providerData.some((provider) => provider.providerId === 'password')) {
        window.servibookUser = null;
        try { await signOut(auth); }
        catch (error) { console.error('Unable to sign out unverified account:', error); }
        if (isProtectedAuthPage()) window.location.replace('login.html?unverified=1');
        return;
    }
    window.servibookUser = user || null;
    let profile = null;
    if (user) {
        try {
            const snapshot = await getDoc(doc(db, 'users', user.uid));
            profile = snapshot.exists() ? snapshot.data() : null;
        } catch (error) { console.error('Unable to load the signed-in profile:', error); }
    }
    document.querySelectorAll('[data-auth-only]').forEach((element) => { element.hidden = !user; });
    document.querySelectorAll('[data-guest-only]').forEach((element) => { element.hidden = Boolean(user); });
    document.querySelectorAll('[data-role]').forEach((element) => { element.hidden = !user || profile?.role !== element.dataset.role; });
    document.querySelectorAll('.auth-user').forEach((element) => element.classList.toggle('d-none', !user));
    document.querySelectorAll('.auth-guest').forEach((element) => element.classList.toggle('d-none', Boolean(user)));
    const dashboardLink = document.querySelector('[data-dashboard-link]');
    if (dashboardLink) {
        const canOpenDashboard = profile?.role === 'admin' || profile?.role === 'provider';
        dashboardLink.href = profile?.role === 'admin' ? 'admin-dashboard.html' : 'provider-dashboard.html';
        dashboardLink.classList.toggle('d-none', !user || !canOpenDashboard);
    }
    document.querySelectorAll('.user-welcome').forEach((element) => { element.textContent = user ? `Hi, ${profile?.fullName || user.displayName || 'there'}` : ''; });
    document.querySelectorAll('.sidebar-profile h3').forEach((element) => { element.textContent = profile?.fullName || user?.displayName || ''; });
    const requiredRole = document.body.dataset.requiresRole;
    if (document.body.hasAttribute('data-requires-auth') && !user) {
        window.location.replace('login.html');
    } else if (requiredRole && profile?.role !== requiredRole) {
        window.location.replace('index.html');
    }
}, (error) => console.error('Auth state listener failed:', error));

let logoutReturnFocus = null;
function ensureLogoutModal() {
    let modal = document.getElementById('logout-modal');
    if (modal) return modal;
    document.body.insertAdjacentHTML('beforeend', `
      <div id="logout-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="logout-modal-title">
        <div class="modal-card modal-card-dark">
          <div class="modal-icon-wrapper logout-icon-bg">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
              <polyline points="16 17 21 12 16 7"></polyline>
              <line x1="21" y1="12" x2="9" y2="12"></line>
            </svg>
          </div>
          <h3 id="logout-modal-title" class="modal-title">Log Out of SERVIBOOK?</h3>
          <p class="modal-description">Are you sure you want to log out of your account?</p>
          <div class="modal-actions">
            <button type="button" id="close-logout-modal-btn" class="btn-modal-secondary">Stay Logged In</button>
            <button type="button" id="confirm-logout-btn" class="btn-modal-primary">Yes, Log Out</button>
          </div>
        </div>
      </div>`);
    modal = document.getElementById('logout-modal');
    const closeModal = () => {
        modal.classList.add('hidden');
        logoutReturnFocus?.focus?.();
    };
    document.getElementById('close-logout-modal-btn').addEventListener('click', closeModal);
    modal.addEventListener('click', (event) => { if (event.target === modal) closeModal(); });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !modal.classList.contains('hidden')) closeModal();
    });
    document.getElementById('confirm-logout-btn').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        button.textContent = 'Logging Out…';
        try {
            await signOutUser();
            window.location.assign('login.html');
        } catch (error) {
            alert(error.message || 'Unable to sign out.');
        } finally {
            button.disabled = false;
            button.textContent = 'Yes, Log Out';
        }
    });
    return modal;
}

document.addEventListener('click', (event) => {
    const logoutTrigger = event.target.closest('[data-firebase-signout]');
    if (!logoutTrigger) return;
    event.preventDefault();
    logoutReturnFocus = logoutTrigger;
    const modal = ensureLogoutModal();
    modal.classList.remove('hidden');
    document.getElementById('close-logout-modal-btn').focus();
});

