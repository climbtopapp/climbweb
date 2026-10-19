// Supabase Configuration
const SUPABASE_URL = "https://kyeclvdgzigiwqimqdvg.supabase.co";
const SUPABASE_KEY = "sb_publishable_ZN4NvIXuymJ2QvbdQ5qDkg_BVf4q7Wz";

// Initialize Supabase Client
const supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// Application State
const DEFAULT_AVATAR = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><circle cx='12' cy='12' r='12' fill='%23e6f0fa'/><circle cx='12' cy='8' r='4' fill='%2363a4ff'/><path d='M12 14c-4 0-6 2-6 3v1h12v-1c0-1-2-3-6-3z' fill='%2363a4ff'/></svg>";

let currentUser = null;
let currentProfile = null;
let currentMatchup = [];
let selectedRegistrationFileBlob = null;
let selectedRegistrationFileType = "image/jpeg";
let userCoordinates = { lat: null, lng: null };
let userState = "";
let userVotePreference = "everyone";
let currentLeaderboardTab = "global";
let currentLeaderboardGender = "everyone";
let currentClubInfo = null;
let currentClubMembers = [];
let isMashClubMode = false;
var mashScope = 'global';
window.mashScope = 'global';

let currentCroppingContext = "register";
let isSignUp = false;
let userToBlockId = null;
let cropState = {
  imgSrc: null,
  zoom: 1,
  x: 0,
  y: 0,
  isDragging: false,
  startX: 0,
  startY: 0,
  imgWidth: 0,
  imgHeight: 0
};

// --- Core Global Helper Functions ---
function getAvailableSteps(profile = currentProfile) {
  if (!profile) return 0;
  const votes = profile.votes_cast || 0;
  const igBonus = profile.claimed_ig_bonus ? 50 : 0;
  const bonus = profile.bonus_steps || 0;
  const spent = profile.steps_spent || 0;
  return Math.max(0, votes + igBonus + bonus - spent);
}

function isFeatureUnlocked(featureId, profile = currentProfile) {
  if (!profile) return false;
  const unlocked = profile.unlocked_features || [];
  return unlocked.includes(featureId);
}

function updateStepsDisplay() {
  const avail = getAvailableSteps();
  const mashCount = document.getElementById('mash-steps-count');
  if (mashCount) mashCount.innerText = `${avail} Steps`;
  const statVotes = document.getElementById('stat-votes');
  if (statVotes) statVotes.innerText = avail;
}

async function unlockFeature(featureId, cost) {
  if (!currentProfile || !currentUser) return false;
  const avail = getAvailableSteps(currentProfile);
  if (avail < cost) {
    showToast(`Need ${cost} Steps. (You have ${avail} Steps)`, 'error');
    return false;
  }

  const currentUnlocked = currentProfile.unlocked_features || [];
  if (currentUnlocked.includes(featureId)) return true;

  const updatedUnlocked = [...currentUnlocked, featureId];
  const newSpent = (currentProfile.steps_spent || 0) + cost;

  currentProfile.unlocked_features = updatedUnlocked;
  currentProfile.steps_spent = newSpent;

  updateStepsDisplay();
  if (typeof updateNavigationLocks === 'function') updateNavigationLocks();
  if (typeof updateProfileUI === 'function') updateProfileUI();

  try {
    const { error } = await supabaseClient
      .from('profiles')
      .update({
        unlocked_features: updatedUnlocked,
        steps_spent: newSpent
      })
      .eq('id', currentUser.id);

    if (error) console.warn('Supabase unlockFeature update warning:', error);
    return true;
  } catch (err) {
    console.error('Failed to sync unlockFeature:', err);
    return true;
  }
}

async function unlockInstagram(targetUserId, cost = 25) {
  if (!currentProfile || !currentUser) return null;
  const avail = getAvailableSteps(currentProfile);
  if (avail < cost) {
    showToast(`Need ${cost} Steps to reveal Instagram. (You have ${avail} Steps)`, 'error');
    return null;
  }

  const targetIdStr = String(targetUserId);
  const currentUnlocked = (currentProfile.unlocked_instagrams || []).map(String);

  // 1. Attempt secure server-side RPC first
  try {
    const { data: rpcRes, error: rpcErr } = await supabaseClient.rpc('unlock_user_instagram', {
      target_user_id: targetUserId
    });

    if (!rpcErr && rpcRes && rpcRes.success) {
      if (!currentUnlocked.includes(targetIdStr)) {
        currentUnlocked.push(targetIdStr);
      }
      currentProfile.unlocked_instagrams = currentUnlocked;
      if (rpcRes.steps_spent !== undefined) {
        currentProfile.steps_spent = rpcRes.steps_spent;
      } else {
        currentProfile.steps_spent = (currentProfile.steps_spent || 0) + (rpcRes.already_unlocked ? 0 : cost);
      }
      updateStepsDisplay();
      if (typeof updateProfileUI === 'function') updateProfileUI();
      return (rpcRes.instagram_handle || '').replace(/^@/, '').trim();
    } else if (rpcErr && rpcErr.message && rpcErr.message.includes('Insufficient steps')) {
      showToast('Need 25 Steps to reveal Instagram.', 'error');
      return null;
    }
  } catch (rpcEx) {
    console.warn('unlock_user_instagram RPC call issue, attempting fallback:', rpcEx);
  }

  // 2. Fallback: If already unlocked locally, fetch handle directly
  if (currentUnlocked.includes(targetIdStr)) {
    try {
      const { data: targetProfile } = await supabaseClient
        .from('profiles')
        .select('instagram_handle')
        .eq('id', targetUserId)
        .single();
      return (targetProfile?.instagram_handle || '').replace(/^@/, '').trim();
    } catch (e) {
      return null;
    }
  }

  // 3. Fallback: Direct database update with strict error handling
  const updatedUnlocked = [...currentUnlocked, targetIdStr];
  const newSpent = (currentProfile.steps_spent || 0) + cost;

  try {
    const { error } = await supabaseClient
      .from('profiles')
      .update({
        unlocked_instagrams: updatedUnlocked,
        steps_spent: newSpent
      })
      .eq('id', currentUser.id);

    if (error) {
      console.error('Failed to sync unlockInstagram:', error);
      showToast('Failed to reveal Instagram. Please try again.', 'error');
      return null;
    }

    currentProfile.unlocked_instagrams = updatedUnlocked;
    currentProfile.steps_spent = newSpent;
    updateStepsDisplay();
    if (typeof updateProfileUI === 'function') updateProfileUI();

    const { data: targetProfile } = await supabaseClient
      .from('profiles')
      .select('instagram_handle')
      .eq('id', targetUserId)
      .single();

    return (targetProfile?.instagram_handle || '').replace(/^@/, '').trim();
  } catch (err) {
    console.error('Failed to sync unlockInstagram:', err);
    showToast('Failed to reveal Instagram. Please try again.', 'error');
    return null;
  }
}

async function saveInstagramHandle(rawHandle) {
  if (!currentProfile || !currentUser) return false;
  let cleanIg = (rawHandle || '').replace(/^@/, '').trim();
  if (cleanIg === '') cleanIg = null;

  let claimedBonus = currentProfile.claimed_ig_bonus || false;
  let awardedBonus = false;
  if (!claimedBonus && cleanIg) {
    claimedBonus = true;
    awardedBonus = true;
  }

  try {
    const { error } = await supabaseClient
      .from('profiles')
      .update({
        instagram_handle: cleanIg,
        claimed_ig_bonus: claimedBonus
      })
      .eq('id', currentUser.id);

    if (error) throw error;

    currentProfile.instagram_handle = cleanIg;
    currentProfile.claimed_ig_bonus = claimedBonus;

    updateStepsDisplay();
    if (typeof updateProfileUI === 'function') updateProfileUI();

    if (awardedBonus) {
      showToast('Instagram handle saved! +50 Steps added.', 'success');
    } else {
      showToast('Instagram handle saved.', 'success');
    }
    return true;
  } catch (err) {
    console.error('Failed to save Instagram handle:', err);
    showToast('Failed to save Instagram handle. Please try again.', 'error');
    return false;
  }
}

async function sendProfileViewNotification(targetUserId) {
  if (!currentUser || !targetUserId || currentUser.id === String(targetUserId)) return;
  const viewerName = (currentProfile && currentProfile.first_name) ? currentProfile.first_name : 'Someone';
  try {
    await supabaseClient
      .from('notifications')
      .insert({
        user_id: targetUserId,
        title: 'Starred Profile View!',
        message: `${viewerName} checked out your Instagram profile!`,
        type: 'star_view'
      });
  } catch (err) {
    console.warn('Failed to send star view notification:', err);
  }
}

function showIgViewModal(cleanHandle, targetUserId = null) {
  const modal = document.getElementById('ig-view-modal');
  const handleEl = document.getElementById('ig-view-handle');
  if (handleEl) handleEl.innerText = `@${cleanHandle.replace(/^@/, '')}`;
  if (modal) {
    modal.dataset.handle = cleanHandle.replace(/^@/, '');
    modal.classList.remove('hidden');
  }
  if (targetUserId) {
    sendProfileViewNotification(targetUserId);
  }
}

window.getAvailableSteps = getAvailableSteps;
window.isFeatureUnlocked = isFeatureUnlocked;
window.unlockFeature = unlockFeature;
window.unlockInstagram = unlockInstagram;
window.saveInstagramHandle = saveInstagramHandle;
window.sendProfileViewNotification = sendProfileViewNotification;
window.updateStepsDisplay = updateStepsDisplay;
window.showIgViewModal = showIgViewModal;

// DOM Elements
const screens = {
  loader: document.getElementById('screen-loader'),
  landing: document.getElementById('screen-landing'),
  auth: document.getElementById('screen-auth'),
  register: document.getElementById('screen-register'),
  mash: document.getElementById('screen-mash'),
  leaderboard: document.getElementById('screen-leaderboard'),
  clubs: document.getElementById('screen-clubs'),
  profile: document.getElementById('screen-profile')
};

// --- Initialization ---
document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  initAuthListener();
  initCityComboboxes();
  applyOnboardingRotations();
});

// --- Auth State Listener ---
let lastAuthUserId = null;
let isAuthHandling = false;

async function initAuthListener() {
  // Listen for auth state modifications (fires INITIAL_SESSION automatically in Supabase v2)
  supabaseClient.auth.onAuthStateChange(async (event, session) => {
    console.log('Auth state event:', event);
    handleAuthStateChange(session?.user || null);
  });

  // Check initial session as safety fallback
  const { data: { session }, error } = await supabaseClient.auth.getSession();
  if (error) {
    console.error('Error fetching session:', error);
  } else if (session?.user && !lastAuthUserId) {
    handleAuthStateChange(session.user);
  }
}

async function handleAuthStateChange(user) {
  const newUserId = user?.id || null;
  currentUser = user;

  if (!user) {
    lastAuthUserId = null;
    currentProfile = null;
    if (notificationsSubscription) {
      supabaseClient.removeChannel(notificationsSubscription);
      notificationsSubscription = null;
    }
    showScreen('landing');
    return;
  }

  // Prevent duplicate runs if this user is already active and profile is loaded
  if (lastAuthUserId === newUserId && currentProfile) {
    return;
  }
  if (isAuthHandling) return;
  isAuthHandling = true;

  try {
    lastAuthUserId = newUserId;
    // User is authenticated, check profile completion
    showScreen('loader');
    await fetchUserProfile();
  } finally {
    isAuthHandling = false;
  }
}

async function fetchUserProfile() {
  if (!currentUser) return;

  try {
    const { data, error } = await supabaseClient
      .from('profiles')
      .select('*')
      .eq('id', currentUser.id)
      .single();

    if (error) {
      // If profile doesn't exist yet, wait (it might be created by trigger)
      console.warn('Profile not found, retrying...');
      setTimeout(fetchUserProfile, 1000);
      return;
    }

    currentProfile = data;
    updateStepsDisplay();
    updateNavigationLocks();

    // Check if user has completed profile (photo + name + gender)
    if (!currentProfile.avatar_url || !currentProfile.first_name || !currentProfile.gender) {
      showScreen('register');
    } else {
      // Save location from profile
      userCoordinates.lat = currentProfile.latitude;
      userCoordinates.lng = currentProfile.longitude;
      userState = currentProfile.state || "Unknown State";
      userVotePreference = currentProfile.vote_preference || "everyone";

      // Go to main Mash screen immediately for instant startup
      showScreen('mash');
      loadNextMatchup();

      // Concurrently fetch club info & notifications in the background
      Promise.allSettled([
        (async () => {
          try {
            const { data: clubData, error: clubError } = await supabaseClient.rpc('get_my_club');
            if (!clubError && clubData) {
              currentClubInfo = clubData.club;
              currentClubMembers = clubData.members || [];
            } else {
              currentClubInfo = null;
              currentClubMembers = [];
            }
          } catch (e) {
            console.error('Error fetching club info', e);
          }
        })(),
        (async () => {
          try {
            initNotifications();
          } catch (e) {
            console.warn('Error initializing notifications:', e);
          }
        })()
      ]).catch(e => console.warn('Background init warning:', e));
    }
  } catch (err) {
    console.error('Error loading profile:', err);
    showToast('Failed to load profile. Please refresh.', 'error');
  }
}

// --- Screen Router ---
function showScreen(screenId) {
  Object.keys(screens).forEach(key => {
    if (key === screenId) {
      screens[key].classList.add('active');
    } else {
      screens[key].classList.remove('active');
    }
  });

  if (screenId === 'mash' || screenId === 'profile') {
    updateStepsDisplay();
  }

  if (screenId === 'auth') {
    document.getElementById('auth-step-welcome').classList.remove('hidden');
    document.getElementById('auth-step-email').classList.add('hidden');
    document.getElementById('auth-step-otp').classList.add('hidden');
  }

  const bottomNav = document.querySelector('.bottom-nav');
  if (bottomNav) {
    const noNavScreens = ['loader', 'landing', 'auth', 'register'];
    if (noNavScreens.includes(screenId)) {
      bottomNav.classList.add('hidden');
    } else {
      bottomNav.classList.remove('hidden');
      document.querySelectorAll('.bottom-nav .nav-item').forEach(btn => {
        if (btn.getAttribute('data-screen') === screenId) {
          btn.classList.add('active');
        } else {
          btn.classList.remove('active');
        }
      });
    }
  }
}

let notificationsList = [];
let notificationsSubscription = null;

async function initNotifications() {
  if (!currentUser) return;
  await fetchNotifications();
  if (notificationsSubscription) {
    supabaseClient.removeChannel(notificationsSubscription);
  }
  notificationsSubscription = supabaseClient
    .channel('public:notifications')
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'notifications',
      filter: `user_id=eq.${currentUser.id}`
    }, (payload) => {
      notificationsList.unshift(payload.new);
      updateNotificationsUI();
      showToast(`${stripEmojis(payload.new.title)}: ${stripEmojis(payload.new.message)}`, 'info');
    })
    .subscribe();
}

async function fetchNotifications() {
  if (!currentUser) return;
  try {
    const { data, error } = await supabaseClient
      .from('notifications')
      .select('*')
      .eq('user_id', currentUser.id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    notificationsList = data || [];
    updateNotificationsUI();
  } catch (err) {
    console.error('Error fetching notifications:', err);
  }
}

function stripEmojis(str) {
  if (!str) return '';
  return str.replace(/[\u2700-\u27BF]|[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDC00-\uDFFF]/g, '').trim();
}

function updateNotificationsUI() {
  const badge = document.getElementById('notifications-badge');
  const listContainer = document.getElementById('notifications-list');
  if (!badge || !listContainer) return;
  
  const lastOpened = parseInt(localStorage.getItem('climb_last_read_notifications') || '0', 10);
  const newCount = notificationsList.filter(n => new Date(n.created_at).getTime() > lastOpened).length;
  
  if (newCount > 0) {
    badge.innerText = newCount;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
  
  if (notificationsList.length === 0) {
    listContainer.innerHTML = '<div class="input-hint" style="text-align: center; padding: 20px 0;">No notifications yet!</div>';
    return;
  }
  
  listContainer.innerHTML = notificationsList.map(n => {
    const isNew = new Date(n.created_at).getTime() > lastOpened;
    const bgStyle = isNew ? 'var(--primary-light)' : 'var(--bg-secondary)';
    const dateStr = new Date(n.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const cleanTitle = stripEmojis(n.title);
    const cleanMessage = stripEmojis(n.message);
    return `
      <div class="card" style="padding: 12px; border: 2px solid var(--border-color); background-color: ${bgStyle}; text-align: left; display: flex; align-items: flex-start; gap: 12px;">
        <div style="width: 36px; height: 36px; background-color: var(--bg-primary); border: 2px solid var(--border-color); display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
          <svg class="retro-icon" viewBox="0 0 16 16" width="20" height="20" fill="currentColor" style="color: var(--primary-color);">
            <path d="M7 1h2v2H7zm-2 2h6v2H5zm-1 2h8v5l2 2v1H2v-1l2-2V5zm4 9h2v2H8z"/>
          </svg>
        </div>
        <div style="flex: 1; display: flex; flex-direction: column; gap: 4px;">
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
            <span style="font-family: var(--font-display); font-weight: bold; font-size: 0.9rem; color: var(--text-main);">${cleanTitle}</span>
            <span style="font-size: 0.7rem; color: var(--text-muted);">${dateStr}</span>
          </div>
          <p style="font-size: 0.8rem; color: var(--text-main); margin: 0; line-height: 1.4;">${cleanMessage}</p>
        </div>
      </div>
    `;
  }).join('');
}

// --- Event Listeners Setup ---
function setupEventListeners() {
  // Landing Screen: Scroll down indicator
  const btnScrollDown = document.getElementById('btn-scroll-down');
  if (btnScrollDown) {
    btnScrollDown.addEventListener('click', () => {
      const landing = document.getElementById('screen-landing');
      if (landing) landing.scrollTo({ top: landing.clientHeight, behavior: 'smooth' });
    });
  }

  // Landing Screen: Download iOS button
  document.getElementById('btn-landing-download').addEventListener('click', () => {
    window.open('https://testflight.apple.com/join/APqbZqjx', '_blank');
  });

  // Landing Screen: Play on Web Button
  document.getElementById('btn-landing-play-web').addEventListener('click', () => {
    document.getElementById('auth-step-welcome').classList.remove('hidden');
    document.getElementById('auth-step-email').classList.add('hidden');
    document.getElementById('auth-step-otp').classList.add('hidden');
    showScreen('auth');
  });

  // Welcome Screen: Go Back to Landing Page
  document.getElementById('btn-welcome-back-landing').addEventListener('click', () => {
    showScreen('landing');
  });

  // Safety Info popup triggers (Landing + Mash screen)
  document.querySelectorAll('.safety-btn').forEach(btn => {
    if (btn.id === 'btn-open-notifications') return;
    btn.addEventListener('click', () => {
      document.getElementById('safety-modal').classList.remove('hidden');
    });
  });

  // Safety Modal: Close button
  document.getElementById('btn-close-safety').addEventListener('click', () => {
    document.getElementById('safety-modal').classList.add('hidden');
  });

  // Safety Modal: Click outside content
  document.getElementById('safety-modal').addEventListener('click', (e) => {
    if (e.target === document.getElementById('safety-modal')) {
      document.getElementById('safety-modal').classList.add('hidden');
    }
  });

  // Notifications Modal: Open button
  const btnOpenNotif = document.getElementById('btn-open-notifications');
  if (btnOpenNotif) {
    btnOpenNotif.addEventListener('click', () => {
      document.getElementById('notifications-modal').classList.remove('hidden');
      localStorage.setItem('climb_last_read_notifications', Date.now().toString());
      fetchNotifications();
    });
  }

  // Notifications Modal: Close button
  const btnCloseNotif = document.getElementById('btn-close-notifications');
  if (btnCloseNotif) {
    btnCloseNotif.addEventListener('click', () => {
      document.getElementById('notifications-modal').classList.add('hidden');
    });
  }

  // Notifications Modal: Click outside
  const notifModal = document.getElementById('notifications-modal');
  if (notifModal) {
    notifModal.addEventListener('click', (e) => {
      if (e.target === notifModal) {
        notifModal.classList.add('hidden');
      }
    });
  }

  // Mash Cards: Block & Report buttons
  document.getElementById('btn-block-left').addEventListener('click', (e) => {
    e.stopPropagation(); // Prevents triggering a vote on card click
    if (currentMatchup.length >= 2) {
      userToBlockId = currentMatchup[0].id;
      document.getElementById('block-modal').classList.remove('hidden');
    }
  });

  document.getElementById('btn-block-right').addEventListener('click', (e) => {
    e.stopPropagation(); // Prevents triggering a vote on card click
    if (currentMatchup.length >= 2) {
      userToBlockId = currentMatchup[1].id;
      document.getElementById('block-modal').classList.remove('hidden');
    }
  });

  // Block Modal: Cancel
  document.getElementById('btn-cancel-block').addEventListener('click', () => {
    document.getElementById('block-modal').classList.add('hidden');
    userToBlockId = null;
  });

  // Block Modal: Click outside content
  document.getElementById('block-modal').addEventListener('click', (e) => {
    if (e.target === document.getElementById('block-modal')) {
      document.getElementById('block-modal').classList.add('hidden');
      userToBlockId = null;
    }
  });

  // Block Modal: Confirm Block
  document.getElementById('btn-confirm-block').addEventListener('click', async () => {
    if (!userToBlockId || !currentUser) return;

    setButtonLoading('btn-confirm-block', true, 'Blocking...');
    try {
      const { error } = await supabaseClient
        .from('blocks')
        .insert({
          blocker_id: currentUser.id,
          blocked_id: userToBlockId
        });

      if (error && error.code !== '23505') { // Ignore duplicate block error code
        throw error;
      }

      showToast('User blocked and reported.', 'success');
    } catch (err) {
      console.error('Failed to register database block:', err);
      showToast('User blocked.', 'success');
    } finally {
      setButtonLoading('btn-confirm-block', false, 'Block');
      document.getElementById('block-modal').classList.add('hidden');
      userToBlockId = null;
      loadNextMatchup();
    }
  });



  // Welcome Screen: Create Account Button
  document.getElementById('btn-welcome-create').addEventListener('click', () => {
    isSignUp = true;
    document.getElementById('label-email-title').innerText = 'Create Account Email';
    document.getElementById('btn-send-otp').innerText = 'Send Sign Up Code';
    document.getElementById('auth-step-welcome').classList.add('hidden');
    document.getElementById('auth-step-email').classList.remove('hidden');
  });

  // Welcome Screen: Sign In Button
  document.getElementById('btn-welcome-signin').addEventListener('click', () => {
    isSignUp = false;
    document.getElementById('label-email-title').innerText = 'Email Address';
    document.getElementById('btn-send-otp').innerText = 'Send Login Code';
    document.getElementById('auth-step-welcome').classList.add('hidden');
    document.getElementById('auth-step-email').classList.remove('hidden');
  });

  // Email Step: Go Back
  document.getElementById('btn-email-back-welcome').addEventListener('click', () => {
    document.getElementById('auth-step-email').classList.add('hidden');
    document.getElementById('auth-step-welcome').classList.remove('hidden');
  });

  // Auth Form: Send OTP Verification Code
  document.getElementById('form-email').addEventListener('submit', async (e) => {
    e.preventDefault();
    const emailInput = document.getElementById('input-email').value.trim();
    if (!emailInput) return;

    setButtonLoading('btn-send-otp', true, 'Checking...');

    // Check if account exists with this email
    try {
      const { data: existingProfiles, error: checkError } = await supabaseClient
        .from('profiles')
        .select('id')
        .ilike('email', emailInput.toLowerCase())
        .limit(1);

      const exists = existingProfiles && existingProfiles.length > 0;

      if (!isSignUp && !exists) {
        setButtonLoading('btn-send-otp', false, 'Send Login Code');
        showToast('No account found for this email. Please Sign Up to create an account.', 'error');
        return;
      }

      if (isSignUp && exists) {
        showToast('Account found! Sending login code...', 'info');
      }
    } catch (err) {
      console.warn('Error checking email exists:', err);
    }

    setButtonLoading('btn-send-otp', true, 'Sending...');

    const { data, error } = await supabaseClient.auth.signInWithOtp({
      email: emailInput
    });

    setButtonLoading('btn-send-otp', false, isSignUp ? 'Send Sign Up Code' : 'Send Login Code');

    if (error) {
      showToast(error.message, 'error');
    } else {
      showToast('Verification code sent to your email!', 'success');
      document.getElementById('auth-step-email').classList.add('hidden');
      document.getElementById('auth-step-otp').classList.remove('hidden');
      // Autofocus OTP input
      document.getElementById('input-otp').focus();
    }
  });

  // Auth Form: Input listener to clear error
  document.getElementById('input-otp').addEventListener('input', () => {
    const errBox = document.getElementById('otp-error-box');
    if (errBox) errBox.classList.add('hidden');
  });

  // Auth Form: Verify OTP Code
  document.getElementById('form-otp').addEventListener('submit', async (e) => {
    e.preventDefault();
    const emailInput = document.getElementById('input-email').value.trim();
    const otpInput = document.getElementById('input-otp').value.trim();
    const errBox = document.getElementById('otp-error-box');
    if (!emailInput || !otpInput) return;

    if (otpInput.length !== 6) {
      if (errBox) {
        errBox.innerText = 'Please enter the full 6-digit verification code.';
        errBox.classList.remove('hidden');
      }
      showToast('Please enter the full 6-digit verification code.', 'error');
      return;
    }

    setButtonLoading('btn-verify-otp', true, 'Verifying...');
    if (errBox) errBox.classList.add('hidden');

    const { data, error } = await supabaseClient.auth.verifyOtp({
      email: emailInput,
      token: otpInput,
      type: 'email'
    });

    setButtonLoading('btn-verify-otp', false, 'Verify Code');

    if (error) {
      const errMsg = 'Invalid verification code. Please check your code and try again.';
      if (errBox) {
        errBox.innerText = errMsg;
        errBox.classList.remove('hidden');
      }
      showToast(errMsg, 'error');
    }
  });

  // Auth: Go back from OTP screen
  document.getElementById('btn-back-otp').addEventListener('click', () => {
    const errBox = document.getElementById('otp-error-box');
    if (errBox) errBox.classList.add('hidden');
    document.getElementById('auth-step-otp').classList.add('hidden');
    document.getElementById('auth-step-email').classList.remove('hidden');
  });

  // Registration Form: File picker preview & compression
  document.getElementById('input-avatar').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    openCropModal(file, 'register');
  });

  // Registration Form: New field change listeners
  document.getElementById('input-first-name').addEventListener('input', () => checkRegistrationSubmittable());
  document.getElementById('select-state').addEventListener('change', () => checkRegistrationSubmittable());

  // Gender Selection Boxes (auto-advance)
  document.querySelectorAll('.gender-vote-box').forEach(box => {
    box.addEventListener('click', () => {
      document.querySelectorAll('.gender-vote-box').forEach(b => b.classList.remove('selected'));
      box.classList.add('selected');
      document.getElementById('select-gender').value = box.dataset.value;
      checkRegistrationSubmittable();
      
      // Auto-advance to step 4
      setTimeout(() => {
        const currentStep = document.getElementById('reg-step-3');
        if (currentStep && !currentStep.classList.contains('hidden')) {
          currentStep.classList.remove('wizard-active');
          currentStep.classList.add('hidden');
          const nextStep = document.getElementById('reg-step-4');
          if (nextStep) {
            nextStep.classList.remove('hidden');
            nextStep.classList.add('wizard-active');
          }
          applyOnboardingRotations();
        }
      }, 250);
    });
  });

  // Vote Preference Selection Boxes (auto-advance)
  document.querySelectorAll('.vote-pref-box').forEach(box => {
    box.addEventListener('click', () => {
      document.querySelectorAll('.vote-pref-box').forEach(b => b.classList.remove('selected'));
      box.classList.add('selected');
      document.getElementById('select-vote-pref').value = box.dataset.value;
      checkRegistrationSubmittable();
      
      // Auto-advance to step 5
      setTimeout(() => {
        const currentStep = document.getElementById('reg-step-4');
        if (currentStep && !currentStep.classList.contains('hidden')) {
          currentStep.classList.remove('wizard-active');
          currentStep.classList.add('hidden');
          const nextStep = document.getElementById('reg-step-5');
          if (nextStep) {
            nextStep.classList.remove('hidden');
            nextStep.classList.add('wizard-active');
          }
          applyOnboardingRotations();
        }
      }, 250);
    });
  });



  // Registration Form: Submit Profile Setup
  document.getElementById('form-register').addEventListener('submit', async (e) => {
    e.preventDefault();
    const firstName = document.getElementById('input-first-name').value.trim();
    const gender = document.getElementById('select-gender').value;
    const votePref = document.getElementById('select-vote-pref').value;
    const selectedState = document.getElementById('select-state').value;

    if (!selectedRegistrationFileBlob || !currentUser || !firstName || !gender || !votePref || !selectedState) return;

    setButtonLoading('btn-submit-register', true, 'Uploading details...');

    try {
      // 1. Upload avatar to storage bucket 'avatars' in the user's specific folder
      let fileExt = 'jpg';
      if (selectedRegistrationFileType === 'image/png') {
        fileExt = 'png';
      } else if (selectedRegistrationFileType === 'image/svg+xml') {
        fileExt = 'svg';
      } else if (selectedRegistrationFileType === 'image/gif') {
        fileExt = 'gif';
      } else if (selectedRegistrationFileType === 'image/webp') {
        fileExt = 'webp';
      }

      const fileName = `${Date.now()}.${fileExt}`;
      const filePath = `${currentUser.id}/${fileName}`;

      const { error: uploadError } = await supabaseClient.storage
        .from('avatars')
        .upload(filePath, selectedRegistrationFileBlob, {
          cacheControl: '604800',
          contentType: selectedRegistrationFileType,
          upsert: true
        });

      if (uploadError) {
        console.error('STORAGE UPLOAD ERROR:', uploadError);
        throw uploadError;
      }

      // 2. Fetch public url
      const { data: { publicUrl } } = supabaseClient.storage
        .from('avatars')
        .getPublicUrl(filePath);

      // 3. Update profile row with all new fields
      const { error: profileError } = await supabaseClient
        .from('profiles')
        .update({
          avatar_url: publicUrl,
          first_name: firstName,
          gender: gender,
          vote_preference: votePref,
          latitude: userCoordinates.lat,
          longitude: userCoordinates.lng,
          state: selectedState
        })
        .eq('id', currentUser.id);

      if (profileError) {
        console.error('PROFILE UPDATE ERROR:', profileError);
        throw profileError;
      }

      userState = selectedState;
      userVotePreference = votePref;
      showToast('Profile ready! Welcome to Climb.', 'success');

      // Fetch latest profile state and navigate
      await fetchUserProfile();

    } catch (err) {
      console.error('Registration failed:', err);
      showToast(err.message || 'Failed to complete registration.', 'error');
    } finally {
      setButtonLoading('btn-submit-register', false, 'Start Climbing');
    }
  });

  // Registration Wizard Logic — 5 steps: Name, Region, Gender, Vote Pref, Photo
  document.getElementById('btn-next-step-1').addEventListener('click', () => {
    const fName = document.getElementById('input-first-name').value.trim();
    if (!fName) {
      showToast('Please enter your name.', 'error');
      return;
    }
    document.getElementById('reg-step-1').classList.remove('wizard-active');
    document.getElementById('reg-step-1').classList.add('hidden');
    document.getElementById('reg-step-2').classList.remove('hidden');
    document.getElementById('reg-step-2').classList.add('wizard-active');
    applyOnboardingRotations();
  });

  document.getElementById('btn-prev-step-2').addEventListener('click', () => {
    document.getElementById('reg-step-2').classList.remove('wizard-active');
    document.getElementById('reg-step-2').classList.add('hidden');
    document.getElementById('reg-step-1').classList.remove('hidden');
    document.getElementById('reg-step-1').classList.add('wizard-active');
    applyOnboardingRotations();
  });

  document.getElementById('btn-next-step-2').addEventListener('click', () => {
    const selectedState = document.getElementById('select-state').value;
    if (!selectedState) {
      showToast('Please select your region.', 'error');
      return;
    }
    document.getElementById('reg-step-2').classList.remove('wizard-active');
    document.getElementById('reg-step-2').classList.add('hidden');
    document.getElementById('reg-step-3').classList.remove('hidden');
    document.getElementById('reg-step-3').classList.add('wizard-active');
    applyOnboardingRotations();
  });

  document.getElementById('btn-prev-step-3').addEventListener('click', () => {
    document.getElementById('reg-step-3').classList.remove('wizard-active');
    document.getElementById('reg-step-3').classList.add('hidden');
    document.getElementById('reg-step-2').classList.remove('hidden');
    document.getElementById('reg-step-2').classList.add('wizard-active');
    applyOnboardingRotations();
  });

  // Next Step 3 handler removed as gender cards auto-advance

  document.getElementById('btn-prev-step-4').addEventListener('click', () => {
    document.getElementById('reg-step-4').classList.remove('wizard-active');
    document.getElementById('reg-step-4').classList.add('hidden');
    document.getElementById('reg-step-3').classList.remove('hidden');
    document.getElementById('reg-step-3').classList.add('wizard-active');
    applyOnboardingRotations();
  });

  // Next Step 4 handler removed as preference cards auto-advance

  document.getElementById('btn-prev-step-5').addEventListener('click', () => {
    document.getElementById('reg-step-5').classList.remove('wizard-active');
    document.getElementById('reg-step-5').classList.add('hidden');
    document.getElementById('reg-step-4').classList.remove('hidden');
    document.getElementById('reg-step-4').classList.add('wizard-active');
    applyOnboardingRotations();
  });

  // Profile: Edit Photo Update
  const updateAvatarInput = document.getElementById('input-update-avatar');
  if (updateAvatarInput) {
    updateAvatarInput.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file || !currentUser) return;
      
      openCropModal(file, 'profile');
    });
  }



  // Navigation Items
  document.querySelectorAll('.bottom-nav .nav-item').forEach(button => {
    button.addEventListener('click', async (e) => {
      const targetScreen = e.currentTarget.getAttribute('data-screen');
      if (targetScreen) {
        if (targetScreen === 'leaderboard') {
          if (!isFeatureUnlocked('leaderboard')) {
            const avail = getAvailableSteps();
            if (avail < 25) {
              showToast(`Need 25 Steps to access Summit. (You have ${avail} Steps)`, 'error');
              return;
            }
            const confirmUnlock = window.confirm(`Access the Summit leaderboard for 25 Steps? (Your Steps: ${avail})`);
            if (!confirmUnlock) return;
            const success = await unlockFeature('leaderboard', 25);
            if (!success) return;
          }
        } else if (targetScreen === 'clubs') {
          if (!isFeatureUnlocked('clubs')) {
            const avail = getAvailableSteps();
            if (avail < 10) {
              showToast(`Need 10 Steps to access Clubs. (You have ${avail} Steps)`, 'error');
              return;
            }
            const confirmUnlock = window.confirm(`Access Clubs for 10 Steps? (Your Steps: ${avail})`);
            if (!confirmUnlock) return;
            const success = await unlockFeature('clubs', 10);
            if (!success) return;
          }
        }
        showScreen(targetScreen);
        if (targetScreen === 'mash') {
          if (currentMatchup.length === 0) loadNextMatchup();
        } else if (targetScreen === 'leaderboard') {
          loadLeaderboard();
        } else if (targetScreen === 'profile') {
          loadProfileData();
        } else if (targetScreen === 'clubs') {
          loadClubScreen();
        }
      }
    });
  });

  // Settings Modal Controls
  const settingsModal = document.getElementById('settings-modal');
  const btnSettings = document.getElementById('btn-settings');
  const btnCloseSettings = document.getElementById('btn-close-settings');
  const formSettings = document.getElementById('form-settings');
  
  if (btnSettings) {
    btnSettings.addEventListener('click', () => {
      if (!currentProfile) return;
      
      document.getElementById('input-settings-name').value = currentProfile.first_name || '';
      document.getElementById('input-settings-gender').value = currentProfile.gender ? (currentProfile.gender.charAt(0).toUpperCase() + currentProfile.gender.slice(1)) : '';
      document.getElementById('select-settings-vote-pref').value = currentProfile.vote_preference || 'everyone';
      document.getElementById('select-settings-state').value = currentProfile.state || '';
      document.getElementById('input-settings-state-search').value = currentProfile.state || '';
      document.getElementById('settings-avatar-preview').src = currentProfile.avatar_url || DEFAULT_AVATAR;

      const igInput = document.getElementById('input-settings-ig');
      if (igInput) igInput.value = currentProfile.instagram_handle || '';

      const igHint = document.getElementById('hint-ig-bonus');
      if (igHint) {
        if (currentProfile.claimed_ig_bonus) {
          igHint.innerText = '✓ +50 Steps claimed';
          igHint.style.color = 'var(--text-muted)';
        } else {
          igHint.innerHTML = '<span class="badge" style="background: var(--primary-color); color: #000; font-weight: 800; font-size: 0.7rem; padding: 2px 6px; border-radius: 2px; margin-right: 6px;">+50 STEPS</span>Save your Instagram handle to claim bonus Steps.';
          igHint.style.color = 'var(--primary-color)';
        }
      }
      
      settingsModal.classList.remove('hidden');
    });
  }

  // Starred Climbers: View button and modal
  const btnViewStarred = document.getElementById('btn-view-starred');
  const starredModal = document.getElementById('starred-climbers-modal');
  const btnCloseStarred = document.getElementById('btn-close-starred-modal');
  const btnDoneStarred = document.getElementById('btn-done-starred-modal');

  if (btnViewStarred) {
    btnViewStarred.addEventListener('click', () => {
      if (starredModal) starredModal.classList.remove('hidden');
      loadStarredClimbersList();
    });
  }

  if (btnCloseStarred) {
    btnCloseStarred.addEventListener('click', () => {
      if (starredModal) starredModal.classList.add('hidden');
    });
  }

  if (btnDoneStarred) {
    btnDoneStarred.addEventListener('click', () => {
      if (starredModal) starredModal.classList.add('hidden');
    });
  }

  const btnShareProfile = document.getElementById('btn-share-profile');
  if (btnShareProfile) {
    btnShareProfile.addEventListener('click', async () => {
      if (!currentProfile) return;
      
      const firstName = currentProfile.first_name || 'A climber';
      const eloGrade = document.getElementById('stat-elo').innerText || '--';
      const globalRank = document.getElementById('rank-val-global').innerText || '--';
      
      const shareTitle = `Climb Profile: ${firstName}`;
      const shareText = `Check out ${firstName}'s profile on Climb! Current Grade: ${eloGrade} (Global Rank: #${globalRank}). Join Climb to step up and make your way to the top!`;
      const shareUrl = 'https://climb.side-eye.xyz';

      const fullMessage = `${shareText}\n${shareUrl}`;

      if (navigator.share) {
        try {
          await navigator.share({
            title: shareTitle,
            text: fullMessage
          });
          showToast('Profile shared successfully!', 'success');
        } catch (err) {
          console.log('Share error or cancelled:', err);
        }
      } else {
        // Fallback: copy to clipboard
        try {
          const fullMessage = `${shareText}\n${shareUrl}`;
          await navigator.clipboard.writeText(fullMessage);
          showToast('Profile link & stats copied to clipboard!', 'success');
        } catch (err) {
          console.error('Failed to copy profile link:', err);
          showToast('Failed to copy link. Please copy URL manually.', 'error');
        }
      }
    });
  }
  
  if (btnCloseSettings) {
    btnCloseSettings.addEventListener('click', () => {
      settingsModal.classList.add('hidden');
    });
  }
  const btnSaveProfileIg = document.getElementById('btn-save-profile-ig');
  if (btnSaveProfileIg) {
    btnSaveProfileIg.addEventListener('click', async () => {
      const val = document.getElementById('input-profile-ig').value.trim();
      await saveInstagramHandle(val);
    });
  }
  
  if (formSettings) {
    formSettings.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('input-settings-name').value.trim();
      const votePref = document.getElementById('select-settings-vote-pref').value;
      const selectedState = document.getElementById('select-settings-state').value;
      const rawIg = document.getElementById('input-settings-ig') ? document.getElementById('input-settings-ig').value.trim() : '';
      
      let cleanIg = rawIg.replace(/^@/, '').trim();
      if (cleanIg === '') cleanIg = null;

      let claimedBonus = currentProfile.claimed_ig_bonus || false;
      let awardedBonus = false;
      if (!claimedBonus && cleanIg) {
        claimedBonus = true;
        awardedBonus = true;
      }
      
      // Update coordinates based on selected state (city)
      const cityObj = CITIES.find(c => c.name === selectedState);
      let newLat = currentProfile.latitude;
      let newLng = currentProfile.longitude;
      if (cityObj) {
        newLat = cityObj.lat;
        newLng = cityObj.lng;
      }
      
      setButtonLoading('btn-save-settings', true, 'Saving...');
      try {
        const { error } = await supabaseClient
          .from('profiles')
          .update({
            first_name: name,
            vote_preference: votePref,
            state: selectedState,
            latitude: newLat,
            longitude: newLng,
            instagram_handle: cleanIg,
            claimed_ig_bonus: claimedBonus
          })
          .eq('id', currentUser.id);
        
        if (error) throw error;
        
        // Update local state
        currentProfile.first_name = name;
        currentProfile.vote_preference = votePref;
        currentProfile.state = selectedState;
        currentProfile.latitude = newLat;
        currentProfile.longitude = newLng;
        currentProfile.instagram_handle = cleanIg;
        currentProfile.claimed_ig_bonus = claimedBonus;

        userState = selectedState;
        userVotePreference = votePref;
        userCoordinates.lat = newLat;
        userCoordinates.lng = newLng;
        
        await loadProfileData();
        settingsModal.classList.add('hidden');

        if (awardedBonus) {
          showToast('Instagram handle saved! +50 FREE Steps added! 🎉', 'success');
        } else {
          showToast('Settings saved successfully!', 'success');
        }
        
        // Reload matchup matching new preferences/coordinates immediately
        loadNextMatchup();
      } catch (err) {
        console.error(err);
        showToast('Failed to save settings.', 'error');
      } finally {
        setButtonLoading('btn-save-settings', false, 'Save Changes');
      }
    });
  }

  // Crop Viewport Dragging & Zooming Controls
  const cropViewport = document.getElementById('modal-crop-viewport');
  const cropZoomInput = document.getElementById('modal-crop-zoom');
  
  if (cropViewport) {
    const startDrag = (clientX, clientY) => {
      if (!cropState.imgSrc) return;
      cropState.isDragging = true;
      cropState.startX = clientX - cropState.x;
      cropState.startY = clientY - cropState.y;
      cropViewport.style.cursor = 'grabbing';
    };
    
    const moveDrag = (clientX, clientY) => {
      if (!cropState.isDragging) return;
      cropState.x = clientX - cropState.startX;
      cropState.y = clientY - cropState.startY;
      applyCropStateStyles();
    };
    
    const stopDrag = () => {
      cropState.isDragging = false;
      cropViewport.style.cursor = 'move';
    };
    
    cropViewport.addEventListener('mousedown', (e) => startDrag(e.clientX, e.clientY));
    window.addEventListener('mousemove', (e) => moveDrag(e.clientX, e.clientY));
    window.addEventListener('mouseup', stopDrag);
    
    cropViewport.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) {
        startDrag(e.touches[0].clientX, e.touches[0].clientY);
      }
    });
    window.addEventListener('touchmove', (e) => {
      if (e.touches.length === 1) {
        moveDrag(e.touches[0].clientX, e.touches[0].clientY);
      }
    });
    window.addEventListener('touchend', stopDrag);
  }
  
  if (cropZoomInput) {
    cropZoomInput.addEventListener('input', (e) => {
      cropState.zoom = parseFloat(e.target.value);
      applyCropStateStyles();
    });
  }
  
  document.getElementById('btn-cancel-crop').addEventListener('click', () => {
    document.getElementById('crop-modal').classList.add('hidden');
    document.getElementById('input-avatar').value = '';
    document.getElementById('input-update-avatar').value = '';
  });
  
  document.getElementById('btn-apply-crop').addEventListener('click', async () => {
    document.getElementById('crop-modal').classList.add('hidden');
    showToast('Cropping and saving...', 'info');
    
    try {
      const croppedBlob = await getCroppedImageBlob(300);
      
      if (currentCroppingContext === 'register') {
        selectedRegistrationFileBlob = croppedBlob;
        selectedRegistrationFileType = 'image/jpeg';
        
        const previewImg = document.getElementById('upload-avatar-preview');
        const placeholder = document.getElementById('upload-avatar-placeholder');
        
        previewImg.src = URL.createObjectURL(croppedBlob);
        placeholder.classList.add('hidden');
        previewImg.classList.remove('hidden');
        
        checkRegistrationSubmittable();
      } else if (currentCroppingContext === 'profile') {
        const label = document.querySelector('.edit-photo-btn');
        label.innerText = 'Uploading...';
        
        try {
          const filePath = `${currentUser.id}/${Date.now()}.jpg`;
          
          const { error: uploadError } = await supabaseClient.storage
            .from('avatars')
            .upload(filePath, croppedBlob, {
              cacheControl: '604800',
              contentType: 'image/jpeg'
            });
            
          if (uploadError) throw uploadError;
          
          const { data: publicUrlData } = supabaseClient.storage.from('avatars').getPublicUrl(filePath);
          const newAvatarUrl = publicUrlData.publicUrl;
          
          const { error: updateError } = await supabaseClient
            .from('profiles')
            .update({ avatar_url: newAvatarUrl })
            .eq('id', currentUser.id);
            
          if (updateError) throw updateError;
          
          if (currentProfile) currentProfile.avatar_url = newAvatarUrl;
          document.getElementById('profile-avatar').src = newAvatarUrl;
          document.getElementById('settings-avatar-preview').src = newAvatarUrl;
          showToast('Profile photo updated!', 'success');
        } catch (err) {
          console.error(err);
          showToast('Failed to update photo.', 'error');
        } finally {
          label.innerText = 'Change Photo';
        }
      }
    } catch (err) {
      console.error(err);
      showToast('Cropping failed.', 'error');
    }
  });

  // Mash voting click triggers
  document.getElementById('card-left').addEventListener('click', () => recordVote('left'));
  document.getElementById('card-right').addEventListener('click', () => recordVote('right'));

  // Leaderboard Tab Toggle Buttons
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      // Don't affect climb tabs
      if (e.target.id === 'btn-climb-global' || e.target.id === 'btn-climb-club') return;
      
      const tabsDiv = e.target.closest('.tabs');
      tabsDiv.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      e.target.classList.add('active');
      currentLeaderboardTab = e.target.getAttribute('data-tab');
      loadLeaderboard();
    });
  });

  // Leaderboard Gender Filter Buttons
  document.querySelectorAll('.gender-filter-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const container = e.target.closest('.gender-filter-container');
      container.querySelectorAll('.gender-filter-btn').forEach(b => {
        b.classList.remove('active');
        b.style.backgroundColor = 'var(--bg-primary)';
        b.style.color = 'var(--text-muted)';
      });

      e.target.classList.add('active');
      e.target.style.backgroundColor = 'var(--bg-secondary)';
      e.target.style.color = 'var(--text-main)';

      currentLeaderboardGender = e.target.getAttribute('data-gender');
      loadLeaderboard();
    });
  });

  // Climb Tab Toggle Buttons & Global/Region Dropdown
  const btnClimbGlobal = document.getElementById('btn-climb-global');
  const btnClimbClub = document.getElementById('btn-climb-club');
  const globalDropdownMenu = document.getElementById('global-dropdown-menu');
  const globalChevron = document.querySelector('.dropdown-chevron');
  const globalSelectorLabel = document.getElementById('global-selector-label');

  if (btnClimbGlobal && btnClimbClub) {
    btnClimbGlobal.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isMashClubMode) {
        // If coming from Club mode, activate global tab
        btnClimbGlobal.classList.add('active');
        btnClimbClub.classList.remove('active');
        isMashClubMode = false;
        loadNextMatchup();
      }
      // Toggle dropdown menu
      if (globalDropdownMenu) {
        const isHidden = globalDropdownMenu.classList.contains('hidden');
        globalDropdownMenu.classList.toggle('hidden');
        if (globalChevron) globalChevron.classList.toggle('open', isHidden);
      }
    });

    // Dropdown Option Selection
    document.querySelectorAll('.dropdown-option').forEach(optionBtn => {
      optionBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const selectedScope = optionBtn.getAttribute('data-scope');
        
        if (selectedScope === 'region') {
          const region = (currentProfile && currentProfile.state) ? currentProfile.state : userState;
          if (!region) {
            showToast('Please select your region in Settings first.', 'error');
            if (globalDropdownMenu) globalDropdownMenu.classList.add('hidden');
            if (globalChevron) globalChevron.classList.remove('open');
            return;
          }
          mashScope = 'region';
          if (globalSelectorLabel) globalSelectorLabel.innerText = region;
        } else {
          mashScope = 'global';
          if (globalSelectorLabel) globalSelectorLabel.innerText = 'Global';
        }

        // Update active checkmarks and classes
        document.querySelectorAll('.dropdown-option').forEach(opt => {
          const check = opt.querySelector('.option-check');
          if (opt.getAttribute('data-scope') === mashScope) {
            opt.classList.add('active');
            if (check) check.classList.remove('hidden');
          } else {
            opt.classList.remove('active');
            if (check) check.classList.add('hidden');
          }
        });

        // Close dropdown menu
        if (globalDropdownMenu) globalDropdownMenu.classList.add('hidden');
        if (globalChevron) globalChevron.classList.remove('open');

        // Ensure global tab is active
        btnClimbGlobal.classList.add('active');
        btnClimbClub.classList.remove('active');
        isMashClubMode = false;

        loadNextMatchup();
      });
    });

    // Close dropdown on click outside
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.dropdown-wrapper')) {
        if (globalDropdownMenu) globalDropdownMenu.classList.add('hidden');
        if (globalChevron) globalChevron.classList.remove('open');
      }
    });

    btnClimbClub.addEventListener('click', () => {
      const votes = currentProfile ? currentProfile.votes_cast : 0;
      if (votes < 25) {
        showToast(`Cast ${25 - votes} more votes to unlock Clubs.`, 'error');
        return;
      }
      
      if (!currentClubInfo) {
        showToast('You must join a club first to climb against members.', 'error');
        showScreen('clubs');
        loadClubScreen();
        return;
      }
      
      btnClimbClub.classList.add('active');
      btnClimbGlobal.classList.remove('active');
      if (globalDropdownMenu) globalDropdownMenu.classList.add('hidden');
      if (globalChevron) globalChevron.classList.remove('open');
      isMashClubMode = true;
      loadNextMatchup();
    });
  }

  // Club Screen Listeners
  const btnCreateClub = document.getElementById('btn-create-club');
  if (btnCreateClub) btnCreateClub.addEventListener('click', createClub);

  const btnJoinClub = document.getElementById('btn-join-club');
  if (btnJoinClub) btnJoinClub.addEventListener('click', joinClub);

  const btnLeaveClub = document.getElementById('btn-leave-club');
  if (btnLeaveClub) btnLeaveClub.addEventListener('click', leaveClub);

  const btnShareClub = document.getElementById('btn-share-club');
  if (btnShareClub) btnShareClub.addEventListener('click', shareClubCode);

  const btnEditClubName = document.getElementById('btn-edit-club-name');
  if (btnEditClubName) {
    btnEditClubName.addEventListener('click', () => {
      document.getElementById('club-name-display').classList.add('hidden');
      document.getElementById('club-name-edit').classList.remove('hidden');
      document.getElementById('input-edit-club-name').value = currentClubInfo?.name || '';
      document.getElementById('input-edit-club-name').focus();
    });
  }

  const btnSaveClubName = document.getElementById('btn-save-club-name');
  if (btnSaveClubName) btnSaveClubName.addEventListener('click', saveClubName);

  // Profile: Logout Button
  document.getElementById('btn-logout').addEventListener('click', async () => {
    const confirmLogout = window.confirm("Are you sure you want to sign out?");
    if (!confirmLogout) return;

    showToast('Signing out...', 'info');
    await supabaseClient.auth.signOut();
  });

  // Profile: Personal Grade Stat Box Click
  const statBoxGrade = document.getElementById('stat-box-grade');
  if (statBoxGrade) {
    statBoxGrade.addEventListener('click', async () => {
      if (isFeatureUnlocked('grade')) {
        showToast(`Your Personal Grade is ${eloToGrade(currentProfile.elo)}!`, 'info');
        return;
      }
      const avail = getAvailableSteps();
      if (avail < 75) {
        showToast(`Need 75 Steps to reveal Personal Grade. (You have ${avail} Steps)`, 'error');
        return;
      }
      const confirmUnlock = window.confirm(`Reveal your rating on a 0–100 scale for 75 Steps? (Your Steps: ${avail})`);
      if (confirmUnlock) {
        await unlockFeature('grade', 75);
      }
    });
  }

  function updateStepsExplainerButtons() {
    document.querySelectorAll('.btn-explainer-unlock').forEach(btn => {
      const feat = btn.getAttribute('data-feature');
      const cost = parseInt(btn.getAttribute('data-cost') || '0', 10);
      if (isFeatureUnlocked(feat)) {
        btn.innerText = 'Active';
        btn.className = 'btn btn-secondary btn-sm';
        btn.disabled = true;
        btn.style.opacity = '0.7';
      } else {
        const action = feat === 'leaderboard' ? 'Enter' : feat === 'clubs' ? 'Join' : feat === 'grade' ? 'Reveal' : 'View';
        btn.innerText = `${action} (${cost})`;
        btn.className = 'btn btn-primary btn-sm btn-explainer-unlock';
        btn.disabled = false;
        btn.style.opacity = '1';
      }
    });
  }

  document.querySelectorAll('.btn-explainer-unlock').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const feat = btn.getAttribute('data-feature');
      const cost = parseInt(btn.getAttribute('data-cost') || '0', 10);
      if (isFeatureUnlocked(feat)) return;
      const success = await unlockFeature(feat, cost);
      if (success) {
        updateStepsExplainerButtons();
      }
    });
  });

  // Profile: Steps Stat Box Click
  const statBoxSteps = document.getElementById('stat-box-steps');
  if (statBoxSteps) {
    statBoxSteps.addEventListener('click', () => {
      updateStepsExplainerButtons();
      document.getElementById('steps-explainer-modal').classList.remove('hidden');
    });
  }

  const mashStepsBar = document.getElementById('mash-steps-bar');
  if (mashStepsBar) {
    mashStepsBar.addEventListener('click', () => {
      updateStepsExplainerButtons();
      document.getElementById('steps-explainer-modal').classList.remove('hidden');
    });
  }

  const btnCloseStepsExplainer = document.getElementById('btn-close-steps-explainer');
  if (btnCloseStepsExplainer) {
    btnCloseStepsExplainer.addEventListener('click', () => {
      document.getElementById('steps-explainer-modal').classList.add('hidden');
    });
  }

  // Profile: Ranks Item Click
  document.querySelectorAll('.ranks-section .rank-item').forEach(item => {
    item.addEventListener('click', async () => {
      if (isFeatureUnlocked('ranks')) return;
      const avail = getAvailableSteps();
      if (avail < 250) {
        showToast(`Need 250 Steps to unlock Official Leaderboard Ranks. (You have ${avail} Steps)`, 'error');
        return;
      }
      const confirmUnlock = window.confirm(`Unlock Official Leaderboard Ranks for 250 Steps? (Your Steps: ${avail})`);
      if (confirmUnlock) {
        await unlockFeature('ranks', 250);
      }
    });
  });

  // Mash: Instagram Buttons
  const btnIgLeft = document.getElementById('btn-ig-left');
  const btnIgRight = document.getElementById('btn-ig-right');

  if (btnIgLeft) {
    btnIgLeft.addEventListener('click', (e) => {
      e.stopPropagation();
      handleInstagramClick(0);
    });
  }

  if (btnIgRight) {
    btnIgRight.addEventListener('click', (e) => {
      e.stopPropagation();
      handleInstagramClick(1);
    });
  }

  const btnCloseNoIg = document.getElementById('btn-close-no-ig');
  if (btnCloseNoIg) {
    btnCloseNoIg.addEventListener('click', () => {
      const noIgModal = document.getElementById('no-ig-modal');
      if (noIgModal) noIgModal.classList.add('hidden');
    });
  }

  function handleInstagramClick(index) {
    if (!currentMatchup || currentMatchup.length <= index) return;
    const targetUser = currentMatchup[index];
    if (!targetUser || !targetUser.instagram_handle) {
      const noIgModal = document.getElementById('no-ig-modal');
      if (noIgModal) noIgModal.classList.remove('hidden');
      return;
    }

    const cleanHandle = targetUser.instagram_handle.replace(/^@/, '').trim();
    const unlockedIgs = (currentProfile && currentProfile.unlocked_instagrams) || [];

    if (unlockedIgs.includes(targetUser.id)) {
      showIgViewModal(cleanHandle, targetUser.id);
      return;
    }

    // Prompt to unlock for 25 steps
    const modal = document.getElementById('ig-unlock-modal');
    const msg = document.getElementById('ig-unlock-message');
    const bal = document.getElementById('ig-unlock-balance');
    const btnConfirm = document.getElementById('btn-confirm-ig-unlock');

    const avail = getAvailableSteps();
    msg.innerText = "Spend 25 Steps to reveal this climber's Instagram handle.";
    bal.innerText = `Your Steps: ${avail}`;

    if (avail < 25) {
      btnConfirm.disabled = true;
      btnConfirm.innerText = 'Need 25 Steps';
    } else {
      btnConfirm.disabled = false;
      btnConfirm.innerText = 'Reveal Handle (25 Steps)';
    }

    modal.dataset.targetId = targetUser.id;
    modal.classList.remove('hidden');
  }

  const btnConfirmIg = document.getElementById('btn-confirm-ig-unlock');
  const btnCancelIg = document.getElementById('btn-cancel-ig-unlock');
  const igModal = document.getElementById('ig-unlock-modal');

  if (btnCancelIg) {
    btnCancelIg.addEventListener('click', () => {
      igModal.classList.add('hidden');
    });
  }

  if (btnConfirmIg) {
    btnConfirmIg.addEventListener('click', async () => {
      const targetId = igModal.dataset.targetId;
      if (!targetId) return;

      const avail = getAvailableSteps();
      if (avail < 25) {
        showToast(`Need 25 Steps to unlock. (You have ${avail} Steps)`, 'error');
        return;
      }

      setButtonLoading('btn-confirm-ig-unlock', true, 'Unlocking...');
      const unlockedHandle = await unlockInstagram(targetId, 25);
      setButtonLoading('btn-confirm-ig-unlock', false, 'Unlock (25 Steps)');

      if (unlockedHandle) {
        igModal.classList.add('hidden');
        showIgViewModal(unlockedHandle, targetId);
      }
    });
  }

  const btnConfirmIgView = document.getElementById('btn-confirm-ig-view');
  const btnCancelIgView = document.getElementById('btn-cancel-ig-view');
  const igViewModal = document.getElementById('ig-view-modal');

  if (btnCancelIgView) {
    btnCancelIgView.addEventListener('click', () => {
      if (igViewModal) igViewModal.classList.add('hidden');
    });
  }

  if (btnConfirmIgView) {
    btnConfirmIgView.addEventListener('click', () => {
      const handle = igViewModal.dataset.handle;
      if (handle) {
        window.open(`https://instagram.com/${handle}`, '_blank');
      }
      if (igViewModal) igViewModal.classList.add('hidden');
    });
  }

  // Profile: Delete Account Button
  const btnDeleteAccount = document.getElementById('btn-delete-account');
  if (btnDeleteAccount) {
    btnDeleteAccount.addEventListener('click', async () => {
      const confirmDelete = window.confirm(
        'Are you sure you want to permanently delete your account? This cannot be undone. All your data, votes, photos, and club memberships will be erased.'
      );
      if (!confirmDelete) return;

      const doubleConfirm = window.confirm(
        'This is your last chance. Type-confirm not supported in this browser — click OK to permanently delete your account.'
      );
      if (!doubleConfirm) return;

      setButtonLoading('btn-delete-account', true, 'Deleting...');
      try {
        const { error } = await supabaseClient.rpc('delete_own_account');
        if (error) throw error;

        showToast('Account deleted. Goodbye.', 'success');
        await supabaseClient.auth.signOut();
      } catch (err) {
        console.error('Failed to delete account:', err);
        showToast(err.message || 'Failed to delete account.', 'error');
        setButtonLoading('btn-delete-account', false, 'Delete Account');
      }
    });
  }
}

// --- Image Compression Engine with Square Center-Cropping ---
function compressImage(file, targetSize, quality) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target.result;
      img.onload = () => {
        // Handle natural dimensions, especially for SVGs
        let sWidth = img.naturalWidth || img.width;
        let sHeight = img.naturalHeight || img.height;

        if (!sWidth || !sHeight || sWidth <= 0 || sHeight <= 0) {
          reject(new Error('Invalid image dimensions'));
          return;
        }

        const canvas = document.createElement('canvas');
        canvas.width = targetSize;
        canvas.height = targetSize;
        const ctx = canvas.getContext('2d');

        // Calculate source rectangle for center crop to square
        let sx = 0;
        let sy = 0;
        let sSize = Math.min(sWidth, sHeight);

        if (sWidth > sHeight) {
          sx = (sWidth - sHeight) / 2;
        } else if (sHeight > sWidth) {
          sy = (sHeight - sWidth) / 2;
        }

        ctx.drawImage(img, sx, sy, sSize, sSize, 0, 0, targetSize, targetSize);

        canvas.toBlob((blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('Canvas compression failed'));
          }
        }, 'image/jpeg', quality);
      };
      img.onerror = (err) => reject(err);
    };
    reader.onerror = (err) => reject(err);
  });
}

// --- Geolocation (removed — no longer used) ---

function checkRegistrationSubmittable() {
  const submitBtn = document.getElementById('btn-submit-register');
  const firstName = document.getElementById('input-first-name').value.trim();
  const gender = document.getElementById('select-gender').value;
  const votePref = document.getElementById('select-vote-pref').value;
  const selectedState = document.getElementById('select-state').value;

  if (selectedRegistrationFileBlob && firstName && gender && votePref && selectedState) {
    submitBtn.removeAttribute('disabled');
  } else {
    submitBtn.setAttribute('disabled', 'true');
  }
}

// --- Mash Arena Game Functions ---
let isLoadingMatchup = false;
let prefetchedMatchup = null;
let isPrefetching = false;

async function fetchMatchupData() {
  if (!currentUser) return null;
  const activeScope = (typeof mashScope !== 'undefined' ? mashScope : (window.mashScope || 'global'));

  let rpcName = 'get_matchup';
  let rpcArgs = {
    voter_id: currentUser.id,
    pref: userVotePreference || 'everyone'
  };

  if (isMashClubMode && currentClubInfo) {
    rpcName = 'get_matchup_club';
    rpcArgs = {
      voter_id: currentUser.id,
      pref: userVotePreference || 'everyone',
      filter_club_id: currentClubInfo.id
    };
  } else if (activeScope === 'region') {
    const region = (currentProfile && currentProfile.state) ? currentProfile.state : userState;
    if (region) {
      rpcName = 'get_matchup_region';
      rpcArgs = {
        voter_id: currentUser.id,
        pref: userVotePreference || 'everyone',
        filter_state: region
      };
    }
  }

  let data = null;
  let error = null;

  if (activeScope === 'region') {
    const res = await supabaseClient.rpc(rpcName, rpcArgs);
    data = res.data;
    error = res.error;
    if (error) {
      // Fallback query directly from profiles table for state match
      const region = (currentProfile && currentProfile.state) ? currentProfile.state : userState;
      let query = supabaseClient
        .from('profiles')
        .select('id, avatar_url, elo, first_name, instagram_handle')
        .neq('id', currentUser.id)
        .not('avatar_url', 'is', null)
        .eq('state', region);
      if (userVotePreference && userVotePreference !== 'everyone') {
        query = query.eq('gender', userVotePreference);
      }
      const { data: fbData, error: fbError } = await query.limit(20);
      if (!fbError && fbData && fbData.length >= 2) {
        data = fbData.sort(() => 0.5 - Math.random()).slice(0, 2);
        error = null;
      }
    }
  } else {
    const res = await supabaseClient.rpc(rpcName, rpcArgs);
    data = res.data;
    error = res.error;
  }

  if (error) throw error;
  return data;
}

function prefetchNextMatchup() {
  if (isPrefetching || prefetchedMatchup || !currentUser) return;
  isPrefetching = true;
  fetchMatchupData().then(data => {
    if (data && data.length >= 2) {
      prefetchedMatchup = data;
      // Preload images into browser memory cache for instant rendering
      if (data[0] && data[0].avatar_url) {
        const i1 = new Image();
        i1.src = data[0].avatar_url;
      }
      if (data[1] && data[1].avatar_url) {
        const i2 = new Image();
        i2.src = data[1].avatar_url;
      }
    }
  }).catch(e => {
    console.debug('Prefetch silent notice:', e);
  }).finally(() => {
    isPrefetching = false;
  });
}

async function loadNextMatchup() {
  if (!currentUser) return;
  if (isLoadingMatchup) return;
  isLoadingMatchup = true;

  const cardLeft = document.getElementById('card-left');
  const cardRight = document.getElementById('card-right');
  if (cardLeft) cardLeft.classList.add('fade-out');
  if (cardRight) cardRight.classList.add('fade-out');

  // Ensure arena is visible and no matchups message is hidden
  const arenaEl = document.querySelector('#screen-mash .mash-arena');
  if (arenaEl) arenaEl.classList.remove('hidden');
  const noMatchupsView = document.getElementById('view-no-matchups');
  if (noMatchupsView) noMatchupsView.classList.add('hidden');

  try {
    let data = null;
    if (prefetchedMatchup && prefetchedMatchup.length >= 2) {
      data = prefetchedMatchup;
      prefetchedMatchup = null;
    } else {
      // Show loaders only if network fetch is needed
      document.querySelectorAll('.card-loader').forEach(loader => loader.classList.remove('hidden'));
      data = await fetchMatchupData();
    }

    if (!data || data.length < 2) {
      displayNoMatchups();
      return;
    }

    currentMatchup = data;

    // Load left card image
    const imgLeft = document.getElementById('img-left');
    imgLeft.src = data[0].avatar_url || DEFAULT_AVATAR;

    // Load right card image
    const imgRight = document.getElementById('img-right');
    imgRight.src = data[1].avatar_url || DEFAULT_AVATAR;

    // Update Instagram button states
    const btnIgLeft = document.getElementById('btn-ig-left');
    const btnIgRight = document.getElementById('btn-ig-right');

    if (btnIgLeft) {
      if (data[0] && data[0].instagram_handle) {
        btnIgLeft.classList.remove('disabled');
        btnIgLeft.title = 'View Instagram';
      } else {
        btnIgLeft.classList.add('disabled');
        btnIgLeft.title = 'No Instagram handle added';
      }
    }

    if (btnIgRight) {
      if (data[1] && data[1].instagram_handle) {
        btnIgRight.classList.remove('disabled');
        btnIgRight.title = 'View Instagram';
      } else {
        btnIgRight.classList.add('disabled');
        btnIgRight.title = 'No Instagram handle added';
      }
    }

    // Reset error states
    document.querySelectorAll('.card-error').forEach(err => err.classList.add('hidden'));

    // Wait for image loading before hiding spinners
    let loadedCount = 0;
    const hideLoaderIfReady = () => {
      loadedCount++;
      if (loadedCount >= 2) {
        document.querySelectorAll('.card-loader').forEach(loader => loader.classList.add('hidden'));
        const cardLeft = document.getElementById('card-left');
        const cardRight = document.getElementById('card-right');
        if (cardLeft) {
          cardLeft.classList.remove('fade-out');
          cardLeft.style.pointerEvents = 'auto';
        }
        if (cardRight) {
          cardRight.classList.remove('fade-out');
          cardRight.style.pointerEvents = 'auto';
        }
      }
    };

    imgLeft.onload = hideLoaderIfReady;
    imgRight.onload = hideLoaderIfReady;

    // Image error handlers
    imgLeft.onerror = () => {
      document.querySelector('#card-left .card-loader')?.classList.add('hidden');
      document.querySelector('#card-left .card-error')?.classList.remove('hidden');
      hideLoaderIfReady();
    };
    imgRight.onerror = () => {
      document.querySelector('#card-right .card-loader')?.classList.add('hidden');
      document.querySelector('#card-right .card-error')?.classList.remove('hidden');
      hideLoaderIfReady();
    };

    // Apply slight random rotation to cards for a playful feel
    const rotLeft = (Math.random() * 4 - 2).toFixed(1); // -2 to 2 degrees
    const rotRight = (Math.random() * 4 - 2).toFixed(1);
    document.getElementById('card-left').style.transform = `rotate(${rotLeft}deg)`;
    document.getElementById('card-right').style.transform = `rotate(${rotRight}deg)`;

    // In case images are already cached
    if (imgLeft.complete) hideLoaderIfReady();
    if (imgRight.complete) hideLoaderIfReady();

    // Prefetch next matchup in background for zero-latency swiping
    prefetchNextMatchup();

  } catch (err) {
    console.error('Failed to load matchup:', err);
    showToast('Failed to load matchup. Make sure other users exist.', 'error');
  } finally {
    isLoadingMatchup = false;
  }
}

function displayNoMatchups() {
  document.querySelectorAll('.card-loader').forEach(loader => loader.classList.add('hidden'));
  const arena = document.querySelector('#screen-mash .mash-arena');
  if (arena) arena.classList.add('hidden');
  const noMatchupsView = document.getElementById('view-no-matchups');
  if (noMatchupsView) {
    const titleEl = noMatchupsView.querySelector('h3');
    const descEl = noMatchupsView.querySelector('p');
    if (isMashClubMode) {
      if (titleEl) titleEl.innerText = 'Not Enough Members';
      if (descEl) descEl.innerText = 'There are not enough active members in this club with photos to vote on. Invite more club members to join!';
    } else {
      if (titleEl) titleEl.innerText = 'No Matchups Yet';
      if (descEl) descEl.innerText = 'To start voting, invite more friends to join Climb and upload their photos!';
    }
    noMatchupsView.classList.remove('hidden');
  }
}

async function recordVote(side) {
  if (currentMatchup.length < 2 || !currentUser) return;

  const leftUser = currentMatchup[0];
  const rightUser = currentMatchup[1];

  let winnerId, loserId;

  if (side === 'left') {
    winnerId = leftUser.id;
    loserId = rightUser.id;
    document.getElementById('card-left').style.borderColor = 'var(--success-color)';
  } else {
    winnerId = rightUser.id;
    loserId = leftUser.id;
    document.getElementById('card-right').style.borderColor = 'var(--success-color)';
  }

  // Temporarily disable clicks on cards
  document.getElementById('card-left').style.pointerEvents = 'none';
  document.getElementById('card-right').style.pointerEvents = 'none';

  // Haptic feedback on successful vote tap
  if (navigator.vibrate) {
    navigator.vibrate(15);
  }

  if (currentProfile) {
    currentProfile.votes_cast = (currentProfile.votes_cast || 0) + 1;
    updateNavigationLocks();
  }

  // Submit vote in background (non-blocking for instant responsiveness)
  supabaseClient.rpc('cast_vote', {
    winner_id: winnerId,
    loser_id: loserId
  }).then(({ error }) => {
    if (error) {
      console.error('Failed to submit vote:', error);
      showToast('Could not register vote.', 'error');
    }
  }).catch(err => {
    console.error('Failed to submit vote:', err);
    showToast('Could not register vote.', 'error');
  });

  // Fast visual transition into next matchup
  setTimeout(() => {
    document.getElementById('card-left').style.borderColor = 'var(--border-color)';
    document.getElementById('card-right').style.borderColor = 'var(--border-color)';
    
    document.getElementById('card-left').classList.add('fade-out');
    document.getElementById('card-right').classList.add('fade-out');

    loadNextMatchup();
  }, 120);
}

// --- Leaderboards Functions ---
async function loadLeaderboard() {
  if (!currentUser) return;

  const listContainer = document.getElementById('leaderboard-list');

  listContainer.innerHTML = '<div class="text-center py-4"><div class="spinner" style="margin: 20px auto;"></div><p style="color: var(--text-muted);">Rebuilding rankings...</p></div>';

  try {
    // 1. Fetch rankings list
    let leaderboardData = [];
    
    if (currentLeaderboardTab === 'club') {
      if (!currentClubInfo) {
        listContainer.innerHTML = `
          <div class="text-center py-4" style="color: var(--text-muted); font-size: 0.9rem; padding: 40px 0;">
            You must join a club to view its leaderboard.
          </div>`;
        return;
      }
      const { data, error } = await supabaseClient.rpc('get_club_leaderboard', {
        target_club_id: currentClubInfo.id,
        gender_filter: currentLeaderboardGender
      });
      if (error) throw error;
      leaderboardData = data;
    } else {
      const { data, error } = await supabaseClient.rpc('get_leaderboard_data', {
        viewer_id: currentUser.id,
        viewer_lat: userCoordinates.lat || 0,
        viewer_lon: userCoordinates.lng || 0,
        viewer_state: userState || 'Unknown State',
        lb_type: currentLeaderboardTab,
        gender_filter: currentLeaderboardGender
      });
      if (error) throw error;
      leaderboardData = data;
    }

    // 2. Populate rankings in UI
    listContainer.innerHTML = '';

    if (!leaderboardData || leaderboardData.length === 0) {
      listContainer.innerHTML = `
        <div class="text-center py-4" style="color: var(--text-muted); font-size: 0.9rem; padding: 40px 0;">
          No ranking records found for this category yet.
        </div>`;
    } else {
      leaderboardData.forEach((row, index) => {
        const isSelf = row.user_id === currentUser.id;
        const votes = (currentProfile && currentProfile.votes_cast) || 0;
        
        let displayRank = currentLeaderboardTab === 'club' ? (index + 1) : row.relative_rank;
        let displayElo = '';
        
        if (isSelf) {
          let rankThreshold = 500;

          if (votes < rankThreshold) {
            displayRank = '--';
          }
        }

        const hasIg = Boolean(row.instagram_handle && row.instagram_handle.trim().length > 0);
        const isUnlocked = currentProfile && currentProfile.unlocked_instagrams && currentProfile.unlocked_instagrams.map(String).includes(String(row.user_id));

        const rowEl = document.createElement('div');
        rowEl.className = 'rank-row';
        rowEl.innerHTML = `
          <div class="rank-badge">${displayRank}</div>
          <img class="rank-avatar" src="${row.avatar_url || DEFAULT_AVATAR}" alt="Profile Avatar">
          <div class="rank-info">
            <div class="rank-name">${isSelf ? 'You' : (row.first_name || 'Climber')}</div>
            <div class="rank-meta">${row.state || 'Unknown State'}</div>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            ${!isSelf ? `
            <button type="button" class="btn-ig-user ${hasIg ? '' : 'disabled'}" data-userid="${row.user_id}" title="${hasIg ? (isUnlocked ? 'View Instagram (Unlocked)' : 'Unlock Instagram (25 Steps)') : 'No Instagram handle added'}" style="position: static; width: 32px; height: 32px; min-width: 32px; padding: 0; display: inline-flex; align-items: center; justify-content: center;">
              <svg class="retro-icon" viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
                <path d="M8 1l2.3 4.7 5.2.8-3.8 3.7.9 5.2L8 13l-4.6 2.4.9-5.2L.5 6.5l5.2-.8z"/>
              </svg>
            </button>` : ''}
            <div class="rank-elo">${displayElo}</div>
          </div>
        `;

        const starBtn = rowEl.querySelector('.btn-ig-user');
        if (starBtn) {
          starBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (!hasIg) {
              const noIgModal = document.getElementById('no-ig-modal');
              if (noIgModal) noIgModal.classList.remove('hidden');
              return;
            }

            const targetId = row.user_id;
            const cleanHandle = (row.instagram_handle || '').replace(/^@/, '').trim();
            const unlockedList = (currentProfile && currentProfile.unlocked_instagrams) ? currentProfile.unlocked_instagrams.map(String) : [];

            if (unlockedList.includes(String(targetId))) {
              showIgViewModal(cleanHandle, targetId);
            } else {
              const modal = document.getElementById('ig-unlock-modal');
              const msg = document.getElementById('ig-unlock-message');
              const bal = document.getElementById('ig-unlock-balance');
              const btnConfirm = document.getElementById('btn-confirm-ig-unlock');

              const avail = getAvailableSteps();
              if (msg) msg.innerText = "Spend 25 Steps to reveal this climber's Instagram handle.";
              if (bal) {
                bal.innerText = `Your Steps: ${avail}`;
                bal.style.color = avail < 25 ? 'var(--error-color, #ff4d4f)' : 'var(--text-muted)';
              }

              if (btnConfirm) {
                if (avail < 25) {
                  btnConfirm.disabled = true;
                  btnConfirm.innerText = 'Need 25 Steps';
                  btnConfirm.classList.add('disabled');
                } else {
                  btnConfirm.disabled = false;
                  btnConfirm.innerText = 'Reveal Handle (25 Steps)';
                  btnConfirm.classList.remove('disabled');
                }
              }

              if (modal) {
                modal.dataset.targetId = targetId;
                modal.classList.remove('hidden');
              }
            }
          });
        }

        listContainer.appendChild(rowEl);
      });
    }

    // 3. Fetch user specific ranks to populate sticky footer
    const { data: rankStats, error: statsError } = await supabaseClient.rpc('get_user_ranks', {
      user_id_param: currentUser.id,
      viewer_lat: userCoordinates.lat || 0,
      viewer_lon: userCoordinates.lng || 0,
      viewer_state: userState || 'Unknown State'
    });

    const stickyRow = document.getElementById('user-sticky-rank');

    if (!isFeatureUnlocked('ranks', currentProfile)) {
      if (stickyRow) stickyRow.classList.add('hidden');
      return;
    }

    const stats = (!statsError && rankStats && rankStats.length > 0) ? rankStats[0] : null;
    let displayRank = '--';
    let displayTotal = '--';
    let scopeLabel = '';

    // Check if self is in the loaded list
    const myIndexInList = leaderboardData.findIndex(row => row.user_id === currentUser.id);

    if (currentLeaderboardTab === 'global') {
      scopeLabel = 'Global';
      if (myIndexInList !== -1) {
        displayRank = leaderboardData[myIndexInList].relative_rank || (myIndexInList + 1);
        displayTotal = leaderboardData.length;
      } else if (stats && stats.global_rank > 0) {
        displayRank = stats.global_rank;
        displayTotal = stats.total_global;
      }
    } else if (currentLeaderboardTab === 'state') {
      scopeLabel = userState || 'Regional';
      if (myIndexInList !== -1) {
        displayRank = leaderboardData[myIndexInList].relative_rank || (myIndexInList + 1);
        displayTotal = leaderboardData.length;
      } else if (stats && stats.state_rank > 0) {
        displayRank = stats.state_rank;
        displayTotal = stats.total_state;
      }
    } else if (currentLeaderboardTab === 'club' && currentClubInfo) {
      scopeLabel = currentClubInfo.name || 'Club';
      if (myIndexInList !== -1) {
        displayRank = myIndexInList + 1;
        displayTotal = leaderboardData.length;
      }
    }

    if (displayRank !== '--' && currentProfile) {
      const votes = currentProfile.votes_cast || 0;
      document.getElementById('sticky-user-avatar').src = currentProfile.avatar_url || DEFAULT_AVATAR;
      
      const threshold = 500;
      if (votes < threshold) {
        document.getElementById('sticky-user-location').innerText = `${scopeLabel} (${threshold - votes} more votes needed)`;
        stickyRow.querySelector('.user-rank').innerText = '--';
      } else {
        document.getElementById('sticky-user-location').innerText = `${scopeLabel} (Rank #${displayRank} of ${displayTotal})`;
        stickyRow.querySelector('.user-rank').innerText = displayRank;
      }

      const stickyEloEl = document.getElementById('sticky-user-elo');
      if (stickyEloEl) stickyEloEl.classList.add('hidden');
      stickyRow.classList.remove('hidden');
    } else {
      stickyRow.classList.add('hidden');
    }

  } catch (err) {
    console.error('Failed to load leaderboard:', err);
    showToast(`Failed to load rankings snapshot: ${err.message || err}`, 'error');
  }
}

// --- Profile Page Functions ---
async function loadProfileData() {
  if (!currentUser) return;

  try {
    const { data: profile, error } = await supabaseClient
      .from('profiles')
      .select('*')
      .eq('id', currentUser.id)
      .single();

    if (error) throw error;
    currentProfile = profile;

    // First time opening profile: auto-present steps explainer
    if (!localStorage.getItem('climb_seen_steps_explainer')) {
      const explainer = document.getElementById('steps-explainer-modal');
      if (explainer) explainer.classList.remove('hidden');
      localStorage.setItem('climb_seen_steps_explainer', 'true');
    }

    const displayName = profile.first_name || maskEmail(profile.email);

    document.getElementById('profile-avatar').src = profile.avatar_url || DEFAULT_AVATAR;
    document.getElementById('profile-email-display').innerText = displayName;
    document.getElementById('profile-location-display').innerText = `Region: ${profile.state || 'Unknown'}`;

    const profileIgInput = document.getElementById('input-profile-ig');
    if (profileIgInput) {
      profileIgInput.value = profile.instagram_handle ? profile.instagram_handle.replace(/^@/, '') : '';
    }

    const profileIgHint = document.getElementById('hint-profile-ig-bonus');
    if (profileIgHint) {
      if (profile.claimed_ig_bonus) {
        profileIgHint.style.display = 'none';
      } else {
        profileIgHint.style.display = 'block';
        profileIgHint.innerText = 'Save your Instagram handle to claim +50 FREE Steps!';
        profileIgHint.style.color = 'var(--primary-color)';
      }
    }

    const stepsPromoHint = document.getElementById('hint-steps-promo');
    if (stepsPromoHint) {
      if (profile.claimed_ig_bonus || profile.instagram_handle) {
        stepsPromoHint.style.display = 'none';
      } else {
        stepsPromoHint.style.display = 'block';
      }
    }

    updateStepsDisplay();
    updateNavigationLocks();

    const starredCountEl = document.getElementById('starred-climbers-count');
    if (starredCountEl) {
      const unlocked = (profile && profile.unlocked_instagrams) || [];
      starredCountEl.innerText = `${unlocked.length} profile${unlocked.length === 1 ? '' : 's'} unlocked`;
    }

    const lockIconSvg = '<svg class="retro-icon" viewBox="0 0 16 16" width="12" height="12" fill="currentColor" style="margin-right: 4px;"><path d="M4 6V4a4 4 0 1 1 8 0v2h1v8H3V6h1zm2 0h4V4a2 2 0 1 0-4 0v2z"/></svg>';

    const gradeUnlocked = isFeatureUnlocked('grade', profile);
    if (gradeUnlocked) {
      document.getElementById('stat-elo').innerText = eloToGrade(profile.elo);
    } else {
      document.getElementById('stat-elo').innerHTML = `${lockIconSvg} 75 Steps`;
    }

    const ranksUnlocked = isFeatureUnlocked('ranks', profile);
    if (!ranksUnlocked) {
      document.getElementById('rank-val-global').innerHTML = `${lockIconSvg} 250 Steps`;
      document.getElementById('rank-val-state').innerHTML = `${lockIconSvg} 250 Steps`;
      document.getElementById('rank-val-club').innerHTML = `${lockIconSvg} 250 Steps`;
    } else {
      document.getElementById('rank-val-global').innerText = '--';
      document.getElementById('rank-val-state').innerText = '--';

      if (!currentClubInfo) {
        document.getElementById('rank-val-club').innerText = 'No Club';
      } else {
        let myClubRank = '--';
        if (currentClubMembers && currentClubMembers.length > 0) {
          const myIndex = currentClubMembers.findIndex(m => m.user_id === currentUser.id);
          if (myIndex !== -1) myClubRank = `${myIndex + 1} / ${currentClubMembers.length}`;
        }
        document.getElementById('rank-val-club').innerText = myClubRank;
      }

      // Fetch user ranks for stats list
      const { data: rankStats, error: statsError } = await supabaseClient.rpc('get_user_ranks', {
        user_id_param: currentUser.id,
        viewer_lat: profile.latitude,
        viewer_lon: profile.longitude,
        viewer_state: profile.state || 'Unknown State'
      });

      if (!statsError && rankStats && rankStats.length > 0) {
        document.getElementById('rank-val-global').innerText = rankStats[0].total_global > 0 ? `${rankStats[0].global_rank} / ${rankStats[0].total_global}` : '--';
        document.getElementById('rank-val-state').innerText = rankStats[0].total_state > 0 ? `${rankStats[0].state_rank} / ${rankStats[0].total_state}` : '--';
      }
    }

  } catch (err) {
    console.error('Failed to load profile information:', err);
    showToast(`Failed to load profile information: ${err.message || err}`, 'error');
  }
}

async function loadStarredClimbersList() {
  const listContainer = document.getElementById('starred-climbers-list');
  if (!listContainer) return;
  const unlockedIds = (currentProfile && currentProfile.unlocked_instagrams) || [];
  if (unlockedIds.length === 0) {
    listContainer.innerHTML = `
      <div style="text-align: center; padding: 36px 12px; color: var(--text-muted);">
        <div style="margin-bottom: 8px; display: flex; justify-content: center;">
          <svg class="retro-icon" viewBox="0 0 16 16" width="36" height="36" fill="var(--primary-color)">
            <path d="M8 1l2.3 4.7 5.2.8-3.8 3.7.9 5.2L8 13l-4.6 2.4.9-5.2L.5 6.5l5.2-.8z"/>
          </svg>
        </div>
        <p style="font-weight: bold; margin-bottom: 6px; color: var(--text-main); font-size: 1rem;">No Starred Climbers Yet</p>
        <p style="font-size: 0.85rem; line-height: 1.4; max-width: 280px; margin: 0 auto;">Star climbers on the Summit or in Matchups to reveal and view their Instagram handles here anytime.</p>
      </div>`;
    return;
  }

  listContainer.innerHTML = '<div style="text-align: center; padding: 36px 0;"><div class="spinner" style="margin: 0 auto 10px;"></div><p style="color: var(--text-muted); font-size: 0.85rem;">Loading starred profiles...</p></div>';

  try {
    const { data: users, error } = await supabaseClient
      .from('profiles')
      .select('id, first_name, avatar_url, state, instagram_handle')
      .in('id', unlockedIds);

    if (error) throw error;
    if (!users || users.length === 0) {
      listContainer.innerHTML = '<div style="text-align: center; padding: 24px; color: var(--text-muted); font-size: 0.85rem;">No active profiles found.</div>';
      return;
    }

    listContainer.innerHTML = '';
    users.forEach(user => {
      const cleanHandle = (user.instagram_handle || '').replace(/^@/, '').trim();
      const itemEl = document.createElement('div');
      itemEl.className = 'card';
      itemEl.style.cssText = 'padding: 10px 12px; display: flex; align-items: center; justify-content: space-between; gap: 10px; border: 2px solid var(--border-color); background: var(--bg-primary);';
      itemEl.innerHTML = `
        <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
          <img src="${user.avatar_url || DEFAULT_AVATAR}" alt="${user.first_name || 'Climber'}" style="width: 40px; height: 40px; object-fit: cover; border: 2px solid var(--border-color); flex-shrink: 0; background: var(--bg-secondary);">
          <div style="min-width: 0;">
            <div style="font-weight: bold; font-size: 0.95rem; color: var(--text-main); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${user.first_name || 'Climber'}</div>
            <div style="font-size: 0.8rem; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${user.state || 'Unknown Region'}</div>
            <div style="font-size: 0.8rem; color: var(--primary-color); font-weight: bold; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px;">@${cleanHandle || 'unnamed'}</div>
          </div>
        </div>
        ${cleanHandle ? `
        <button type="button" class="btn btn-primary btn-open-starred-ig" data-handle="${cleanHandle}" style="padding: 7px 14px; font-size: 0.8rem; flex-shrink: 0; display: flex; align-items: center; gap: 4px;">
          Open IG
        </button>` : '<span style="color: var(--text-muted); font-size: 0.75rem;">No Handle</span>'}
      `;

      const btnOpen = itemEl.querySelector('.btn-open-starred-ig');
      if (btnOpen) {
        btnOpen.addEventListener('click', (e) => {
          e.stopPropagation();
          const h = btnOpen.getAttribute('data-handle');
          if (h) {
            window.open(`https://instagram.com/${h}`, '_blank');
          }
        });
      }

      listContainer.appendChild(itemEl);
    });
  } catch (err) {
    console.error('Failed to load starred climbers:', err);
    listContainer.innerHTML = '<div style="text-align: center; padding: 24px; color: var(--error-color); font-size: 0.85rem;">Failed to load starred climbers. Please try again.</div>';
  }
}

// --- Utilities ---
function maskEmail(email) {
  if (!email) return "Anonymous Climber";
  const parts = email.split('@');
  if (parts.length === 2) {
    const name = parts[0];
    const domain = parts[1];
    if (name.length > 2) {
      return name.slice(0, 2) + "•••@" + domain;
    }
    return "•••@" + domain;
  }
  return "Climber";
}

function setButtonLoading(buttonId, isLoading, text) {
  const btn = document.getElementById(buttonId);
  if (isLoading) {
    btn.setAttribute('disabled', 'true');
    btn.innerText = text;
  } else {
    btn.removeAttribute('disabled');
    btn.innerText = text;
  }
}

let lastToastMsg = '';
let lastToastTime = 0;

function showToast(message, type = 'info') {
  const now = Date.now();
  if (message === lastToastMsg && (now - lastToastTime) < 1500) {
    return;
  }
  lastToastMsg = message;
  lastToastTime = now;

  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerText = message;
  container.appendChild(toast);

  // Force browser layout reflow to trigger slide-in transition
  toast.offsetHeight;
  toast.classList.add('show');

  setTimeout(() => {
    toast.classList.remove('show');
    toast.addEventListener('transitionend', () => toast.remove());
  }, 3000);
}

function eloToGrade(elo) {
  if (elo === null || elo === undefined) return '--';
  const val = Number(elo) || 1200;
  const score = Math.min(100, Math.max(1, Math.round(80 + (val - 1200) * 0.04)));
  return `${score}/100`;
}

function updateNavigationLocks() {
  try {
    const summitUnlocked = isFeatureUnlocked('leaderboard');
    document.querySelectorAll('.bottom-nav .nav-item[data-screen="leaderboard"]').forEach(btn => {
      const label = btn.querySelector('.nav-label');
      if (label) {
        if (!summitUnlocked) {
          btn.classList.add('locked-nav');
          label.innerText = '25 Steps';
        } else {
          btn.classList.remove('locked-nav');
          label.innerText = 'Summit';
        }
      }
    });

    const clubsUnlocked = isFeatureUnlocked('clubs');
    document.querySelectorAll('.bottom-nav .nav-item[data-screen="clubs"]').forEach(btn => {
      const label = btn.querySelector('.nav-label');
      if (label) {
        if (!clubsUnlocked) {
          btn.classList.add('locked-nav');
          label.innerText = '10 Steps';
        } else {
          btn.classList.remove('locked-nav');
          label.innerText = 'Clubs';
        }
      }
    });
  } catch (e) {
    console.warn('Warning updating navigation locks:', e);
  }
}

function openCropModal(file, context) {
  currentCroppingContext = context;
  const reader = new FileReader();
  reader.readAsDataURL(file);
  reader.onload = (e) => {
    cropState.imgSrc = e.target.result;
    
    const modalImg = document.getElementById('modal-crop-image');
    modalImg.src = e.target.result;
    modalImg.style.display = 'block';
    
    document.getElementById('crop-modal').classList.remove('hidden');
    
    modalImg.onload = () => {
      const viewportSize = 250;
      const naturalWidth = modalImg.naturalWidth;
      const naturalHeight = modalImg.naturalHeight;
      
      if (naturalWidth > naturalHeight) {
        cropState.imgHeight = viewportSize;
        cropState.imgWidth = (naturalWidth / naturalHeight) * viewportSize;
      } else {
        cropState.imgWidth = viewportSize;
        cropState.imgHeight = (naturalHeight / naturalWidth) * viewportSize;
      }
      
      cropState.x = (viewportSize - cropState.imgWidth) / 2;
      cropState.y = (viewportSize - cropState.imgHeight) / 2;
      cropState.zoom = 1;
      
      const zoomSlider = document.getElementById('modal-crop-zoom');
      zoomSlider.value = 1;
      
      applyCropStateStyles();
    };
  };
}

function applyCropStateStyles() {
  const modalImg = document.getElementById('modal-crop-image');
  const viewportSize = 250;
  
  const width = cropState.imgWidth * cropState.zoom;
  const height = cropState.imgHeight * cropState.zoom;
  
  cropState.x = Math.max(viewportSize - width, Math.min(0, cropState.x));
  cropState.y = Math.max(viewportSize - height, Math.min(0, cropState.y));
  
  modalImg.style.width = width + 'px';
  modalImg.style.height = height + 'px';
  modalImg.style.left = cropState.x + 'px';
  modalImg.style.top = cropState.y + 'px';
}

function getCroppedImageBlob(targetSize = 500) {
  return new Promise((resolve, reject) => {
    if (!cropState.imgSrc) {
      reject(new Error("No image loaded"));
      return;
    }
    const img = new Image();
    img.src = cropState.imgSrc;
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = targetSize;
      canvas.height = targetSize;
      const ctx = canvas.getContext('2d');

      const viewportSize = 250;
      const currentWidth = cropState.imgWidth * cropState.zoom;
      const currentHeight = cropState.imgHeight * cropState.zoom;

      const ratioX = img.naturalWidth / currentWidth;
      const ratioY = img.naturalHeight / currentHeight;

      const sx = -cropState.x * ratioX;
      const sy = -cropState.y * ratioY;
      const sWidth = viewportSize * ratioX;
      const sHeight = viewportSize * ratioY;

      ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, targetSize, targetSize);

      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("Failed to crop image"));
        }
      }, 'image/jpeg', 0.85);
    };
    img.onerror = (err) => reject(err);
  });
}



// =============================================
// Clubs Feature Logic
// =============================================

function loadClubScreen() {
  const viewNoClub = document.getElementById('view-no-club');
  const viewHasClub = document.getElementById('view-has-club');

  if (!viewNoClub || !viewHasClub) return;

  if (!currentClubInfo) {
    viewNoClub.style.display = 'flex';
    viewHasClub.style.display = 'none';
  } else {
    viewNoClub.style.display = 'none';
    viewHasClub.style.display = 'flex';

    document.getElementById('text-club-name').innerText = currentClubInfo.name;
    const textClubCode = document.getElementById('text-club-code');
    if (textClubCode) {
      textClubCode.innerText = currentClubInfo.code;
      textClubCode.title = "Click to copy code";
      textClubCode.style.cursor = "pointer";
      textClubCode.onclick = () => {
        if (navigator.clipboard && currentClubInfo?.code) {
          navigator.clipboard.writeText(currentClubInfo.code).then(() => {
            showToast('Club code copied to clipboard!', 'success');
          });
        }
      };
    }
    document.getElementById('text-club-member-count').innerText = currentClubMembers.length;
    
    // Edit features for creator
    if (currentClubInfo.created_by === currentUser.id) {
      document.getElementById('btn-edit-club-name').classList.remove('hidden');
      document.getElementById('text-leave-club-warning').classList.remove('hidden');
    } else {
      document.getElementById('btn-edit-club-name').classList.add('hidden');
      document.getElementById('text-leave-club-warning').classList.add('hidden');
    }

    // Render Members List
    const membersListContainer = document.getElementById('club-members-list');
    membersListContainer.innerHTML = '';
    
    const sortedMembers = [...currentClubMembers].sort((a, b) => {
      if (a.user_id === currentClubInfo.created_by) return -1;
      if (b.user_id === currentClubInfo.created_by) return 1;
      return (a.first_name || '').localeCompare(b.first_name || '');
    });

    sortedMembers.forEach((member) => {
      const isSelf = member.user_id === currentUser.id;
      const isCreator = currentClubInfo.created_by === currentUser.id;
      
      const rowEl = document.createElement('div');
      rowEl.className = 'rank-row';
      
      let removeBtnHtml = '';
      if (isCreator && !isSelf) {
        removeBtnHtml = `<button class="btn btn-sm" onclick="removeClubMember('${member.user_id}')" style="background:transparent; color:#ff4d4d; border:none; padding:4px;">✕</button>`;
      }

      rowEl.innerHTML = `
        <img class="rank-avatar" src="${member.avatar_url || DEFAULT_AVATAR}" alt="Avatar">
        <div class="rank-info" style="flex-grow: 1;">
          <div class="rank-name">${isSelf ? 'You' : member.first_name} ${member.user_id === currentClubInfo.created_by ? '(Creator)' : ''}</div>
          <div class="rank-meta">${member.state || 'Unknown'}</div>
        </div>
        ${removeBtnHtml}
      `;
      membersListContainer.appendChild(rowEl);
    });
  }
}

async function createClub() {
  const nameInput = document.getElementById('input-create-club-name');
  const name = nameInput.value.trim();
  if (!name) return;

  setButtonLoading('btn-create-club', true, 'Creating...');
  try {
    const { data, error } = await supabaseClient.rpc('create_club', { club_name: name });
    if (error) throw error;
    
    showToast('Club created!', 'success');
    nameInput.value = '';
    
    // Refresh club state
    const { data: clubData, error: clubError } = await supabaseClient.rpc('get_my_club');
    if (!clubError && clubData) {
      currentClubInfo = clubData.club;
      currentClubMembers = clubData.members || [];
      loadClubScreen();
    }
  } catch (err) {
    showToast(err.message || 'Failed to create club', 'error');
  } finally {
    setButtonLoading('btn-create-club', false, 'Create Club');
  }
}

async function joinClub() {
  const codeInput = document.getElementById('input-join-club-code');
  const code = codeInput.value.trim().toUpperCase();
  if (!code || code.length !== 6) {
    showToast('Please enter a valid 6-character code', 'error');
    return;
  }

  setButtonLoading('btn-join-club', true, 'Joining...');
  try {
    const { data, error } = await supabaseClient.rpc('join_club', { invite_code: code });
    if (error) throw error;
    
    showToast('Joined club successfully!', 'success');
    codeInput.value = '';
    
    // Refresh club state
    const { data: clubData, error: clubError } = await supabaseClient.rpc('get_my_club');
    if (!clubError && clubData) {
      currentClubInfo = clubData.club;
      currentClubMembers = clubData.members || [];
      loadClubScreen();
    }
  } catch (err) {
    const msg = (err && (err.message || err.details || '')) + '';
    if (msg.toLowerCase().includes('no club') || msg.toLowerCase().includes('not found')) {
      showToast('No club code found', 'error');
    } else if (msg.toLowerCase().includes('leave your current club')) {
      showToast('You must leave your current club before joining another', 'error');
    } else if (msg.toLowerCase().includes('100 votes')) {
      showToast('You must cast at least 100 votes to access Clubs.', 'error');
    } else {
      showToast('No club code found', 'error');
    }
  } finally {
    setButtonLoading('btn-join-club', false, 'Join Club');
  }
}

async function leaveClub() {
  const isCreator = currentClubInfo && currentClubInfo.created_by === currentUser.id;
  const msg = isCreator ? "Are you sure? Since you are the creator, this will permanently delete the club and remove all members." : "Are you sure you want to leave this club?";
  if (!confirm(msg)) return;

  try {
    const { error } = await supabaseClient.rpc('leave_club');
    if (error) throw error;
    
    showToast(isCreator ? 'Club deleted.' : 'You have left the club.', 'success');
    
    // Clear state
    currentClubInfo = null;
    currentClubMembers = [];
    isMashClubMode = false;
    document.getElementById('btn-climb-global')?.click(); // Reset mash screen toggle
    loadClubScreen();
  } catch (err) {
    showToast(err.message || 'Failed to leave club', 'error');
  }
}

async function saveClubName() {
  const nameInput = document.getElementById('input-edit-club-name');
  const newName = nameInput.value.trim();
  if (!newName || newName === currentClubInfo.name) {
    document.getElementById('club-name-display').classList.remove('hidden');
    document.getElementById('club-name-edit').classList.add('hidden');
    return;
  }

  setButtonLoading('btn-save-club-name', true, 'Saving...');
  try {
    const { error } = await supabaseClient.rpc('update_club_name', { new_name: newName });
    if (error) throw error;
    
    showToast('Club name updated', 'success');
    currentClubInfo.name = newName;
    document.getElementById('text-club-name').innerText = newName;
  } catch (err) {
    showToast(err.message || 'Failed to update club name', 'error');
  } finally {
    setButtonLoading('btn-save-club-name', false, 'Save');
    document.getElementById('club-name-display').classList.remove('hidden');
    document.getElementById('club-name-edit').classList.add('hidden');
  }
}

window.removeClubMember = async function(userId) {
  if (!confirm('Are you sure you want to remove this member?')) return;
  
  try {
    const { error } = await supabaseClient.rpc('remove_club_member', { target_user_id: userId });
    if (error) throw error;
    
    showToast('Member removed', 'success');
    
    // Refresh club state
    const { data: clubData, error: clubError } = await supabaseClient.rpc('get_my_club');
    if (!clubError && clubData) {
      currentClubMembers = clubData.members || [];
      loadClubScreen();
    }
  } catch (err) {
    showToast(err.message || 'Failed to remove member', 'error');
  }
};

function shareClubCode() {
  if (!currentClubInfo) return;
  const shareText = `Join my Climb club: ${currentClubInfo.name}! Invite Code: ${currentClubInfo.code}\n\nJoin here: https://climb.side-eye.xyz`;
  
  if (navigator.share) {
    navigator.share({
      title: 'Join my Club on Climb',
      text: shareText
    }).catch(console.error);
  } else {
    navigator.clipboard.writeText(shareText).then(() => {
      showToast('Invite code copied to clipboard!', 'success');
    });
  }
}

// --- Major Cities Dataset ---
const CITIES = [
  // District of Columbia & US States
  { name: "Washington, D.C.", lat: 38.9072, lng: -77.0369 },
  { name: "Alabama", lat: 32.3182, lng: -86.9023 },
  { name: "Alaska", lat: 63.5887, lng: -154.4931 },
  { name: "Arizona", lat: 34.0489, lng: -111.0937 },
  { name: "Arkansas", lat: 35.2010, lng: -91.8318 },
  { name: "California", lat: 36.7783, lng: -119.4179 },
  { name: "Colorado", lat: 39.5501, lng: -105.7821 },
  { name: "Connecticut", lat: 41.6032, lng: -73.0877 },
  { name: "Delaware", lat: 38.9108, lng: -75.5277 },
  { name: "Florida", lat: 27.6648, lng: -81.5158 },
  { name: "Georgia", lat: 32.1656, lng: -82.9001 },
  { name: "Hawaii", lat: 19.8968, lng: -155.5828 },
  { name: "Idaho", lat: 44.0682, lng: -114.7420 },
  { name: "Illinois", lat: 40.6331, lng: -89.3985 },
  { name: "Indiana", lat: 40.2672, lng: -86.1349 },
  { name: "Iowa", lat: 41.8780, lng: -93.0977 },
  { name: "Kansas", lat: 39.0119, lng: -98.4842 },
  { name: "Kentucky", lat: 37.8393, lng: -84.2700 },
  { name: "Louisiana", lat: 30.9843, lng: -91.9623 },
  { name: "Maine", lat: 45.2538, lng: -69.4455 },
  { name: "Maryland", lat: 39.0458, lng: -76.6413 },
  { name: "Massachusetts", lat: 42.4072, lng: -71.3824 },
  { name: "Michigan", lat: 44.3148, lng: -85.6024 },
  { name: "Minnesota", lat: 46.7296, lng: -94.6859 },
  { name: "Mississippi", lat: 32.3547, lng: -89.3985 },
  { name: "Missouri", lat: 37.9643, lng: -91.8318 },
  { name: "Montana", lat: 46.8797, lng: -110.3626 },
  { name: "Nebraska", lat: 41.4925, lng: -99.9018 },
  { name: "Nevada", lat: 38.8026, lng: -116.4194 },
  { name: "New Hampshire", lat: 43.1939, lng: -71.5724 },
  { name: "New Jersey", lat: 40.0583, lng: -74.4057 },
  { name: "New Mexico", lat: 34.5199, lng: -105.8701 },
  { name: "New York", lat: 40.7128, lng: -74.0060 },
  { name: "North Carolina", lat: 35.7596, lng: -79.0193 },
  { name: "North Dakota", lat: 47.5515, lng: -101.0020 },
  { name: "Ohio", lat: 40.4173, lng: -82.9071 },
  { name: "Oklahoma", lat: 35.4676, lng: -97.5164 },
  { name: "Oregon", lat: 43.8041, lng: -120.5542 },
  { name: "Pennsylvania", lat: 41.2033, lng: -77.1945 },
  { name: "Rhode Island", lat: 41.5801, lng: -71.4774 },
  { name: "South Carolina", lat: 33.8361, lng: -81.1637 },
  { name: "South Dakota", lat: 44.3683, lng: -100.3510 },
  { name: "Tennessee", lat: 35.5175, lng: -86.5804 },
  { name: "Texas", lat: 31.9686, lng: -99.9018 },
  { name: "Utah", lat: 39.3210, lng: -111.0937 },
  { name: "Vermont", lat: 44.5588, lng: -72.5778 },
  { name: "Virginia", lat: 37.4316, lng: -78.6569 },
  { name: "Washington", lat: 47.7511, lng: -120.7401 },
  { name: "West Virginia", lat: 38.5976, lng: -80.4549 },
  { name: "Wisconsin", lat: 43.7844, lng: -88.7879 },
  { name: "Wyoming", lat: 43.0759, lng: -107.2903 },

  // US Territories
  { name: "Puerto Rico", lat: 18.2208, lng: -66.5901 },
  { name: "Guam", lat: 13.4443, lng: 144.7937 },
  { name: "U.S. Virgin Islands", lat: 18.3358, lng: -64.8963 },
  { name: "American Samoa", lat: -14.2710, lng: -170.1322 },
  { name: "Northern Mariana Islands", lat: 15.0979, lng: 145.6739 },

  // Canadian Provinces & Territories
  { name: "Ontario", lat: 51.2538, lng: -85.3232 },
  { name: "Quebec", lat: 52.9399, lng: -73.5491 },
  { name: "British Columbia", lat: 53.7267, lng: -127.6476 },
  { name: "Alberta", lat: 53.9333, lng: -116.5765 },
  { name: "Manitoba", lat: 53.7609, lng: -98.8139 },
  { name: "Saskatchewan", lat: 52.9399, lng: -106.4509 },
  { name: "Nova Scotia", lat: 44.6820, lng: -63.7443 },
  { name: "New Brunswick", lat: 46.5653, lng: -66.4619 },
  { name: "Newfoundland and Labrador", lat: 53.1355, lng: -57.6604 },
  { name: "Prince Edward Island", lat: 46.5107, lng: -63.4168 },
  { name: "Northwest Territories", lat: 64.8255, lng: -124.8457 },
  { name: "Nunavut", lat: 70.2998, lng: -83.1076 },
  { name: "Yukon", lat: 64.2823, lng: -135.0000 }
];

// --- Searchable Combobox logic ---
function initCityComboboxes() {
  setupCityCombobox("combobox-reg-region", "input-state-search", "select-state", "options-reg-region");
  setupCityCombobox("combobox-settings-region", "input-settings-state-search", "select-settings-state", "options-settings-region");
}

function setupCityCombobox(containerId, inputId, hiddenId, optionsId) {
  const container = document.getElementById(containerId);
  const inputEl = document.getElementById(inputId);
  const hiddenEl = document.getElementById(hiddenId);
  const optionsEl = document.getElementById(optionsId);
  
  if (!container || !inputEl || !hiddenEl || !optionsEl) return;

  const dropdown = container.querySelector(".combobox-dropdown");

  function renderOptions(filterText = "") {
    optionsEl.innerHTML = "";
    const filtered = CITIES.filter(c => 
      c.name.toLowerCase().includes(filterText.toLowerCase())
    );
    
    if (filtered.length === 0) {
      const emptyDiv = document.createElement("div");
      emptyDiv.className = "combobox-option";
      emptyDiv.style.color = "var(--text-muted)";
      emptyDiv.style.cursor = "default";
      emptyDiv.innerText = "No states found";
      optionsEl.appendChild(emptyDiv);
      return;
    }
    
    filtered.forEach(city => {
      const option = document.createElement("div");
      option.className = "combobox-option";
      if (hiddenEl.value === city.name) {
        option.classList.add("selected");
      }
      option.innerText = city.name;
      
      option.addEventListener("click", () => {
        hiddenEl.value = city.name;
        inputEl.value = city.name;
        
        // Update user state and coordinates if this is registration
        if (hiddenEl.id === "select-state") {
          userState = city.name;
          userCoordinates.lat = city.lat;
          userCoordinates.lng = city.lng;
          checkRegistrationSubmittable();
        }
        
        dropdown.classList.add("hidden");
      });
      optionsEl.appendChild(option);
    });
  }

  // Open dropdown on focus/click
  inputEl.addEventListener("focus", () => {
    renderOptions(inputEl.value);
    dropdown.classList.remove("hidden");
  });
  
  inputEl.addEventListener("click", () => {
    renderOptions(inputEl.value);
    dropdown.classList.remove("hidden");
  });

  // Filter on type
  inputEl.addEventListener("input", () => {
    renderOptions(inputEl.value);
    dropdown.classList.remove("hidden");
    
    const matchesExact = CITIES.some(c => c.name.toLowerCase() === inputEl.value.trim().toLowerCase());
    if (!matchesExact) {
      hiddenEl.value = "";
      if (hiddenEl.id === "select-state") {
        checkRegistrationSubmittable();
      }
    } else {
      const matchedCity = CITIES.find(c => c.name.toLowerCase() === inputEl.value.trim().toLowerCase());
      hiddenEl.value = matchedCity.name;
      if (hiddenEl.id === "select-state") {
        userState = matchedCity.name;
        userCoordinates.lat = matchedCity.lat;
        userCoordinates.lng = matchedCity.lng;
        checkRegistrationSubmittable();
      }
    }
  });

  // Close dropdown on click outside
  document.addEventListener("click", (e) => {
    if (!container.contains(e.target)) {
      dropdown.classList.add("hidden");
      
      const exactMatch = CITIES.find(c => c.name.toLowerCase() === inputEl.value.trim().toLowerCase());
      if (exactMatch) {
        inputEl.value = exactMatch.name;
        hiddenEl.value = exactMatch.name;
        if (hiddenEl.id === "select-state") {
          userState = exactMatch.name;
          userCoordinates.lat = exactMatch.lat;
          userCoordinates.lng = exactMatch.lng;
          checkRegistrationSubmittable();
        }
      } else if (hiddenEl.value) {
        inputEl.value = hiddenEl.value;
      } else {
        inputEl.value = "";
        hiddenEl.value = "";
        if (hiddenEl.id === "select-state") {
          checkRegistrationSubmittable();
        }
      }
    }
  });
}

// --- Onboarding Card Random Rotations ---
function applyOnboardingRotations() {
  document.querySelectorAll('#screen-auth .mash-card, #screen-register .mash-card').forEach(card => {
    const rot = (Math.random() * 4 - 2).toFixed(1); // Random angle between -2 and 2 degrees
    card.style.transform = `rotate(${rot}deg)`;
  });
}
