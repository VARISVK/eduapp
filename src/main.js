import { bots } from './data/bots.js';
import { questionPools } from './data/questions.js';
import { el } from './lib/dom.js';
import { isExpectedAccept, parseScoreUpdate, safeAvatar, safeText } from './lib/protocol.js';
import {
    calculatePoints,
    isCorrectAnswer,
    QUESTION_SECONDS,
    WRONG_ANSWER_PENALTY
} from './lib/scoring.js';
import { supabase } from './lib/supabase.js';
import { createUser, findUser, saveFinalScore } from './lib/users.js';
import { VoiceManager } from './lib/webrtc.js';

// Global Voice Manager
let voiceManager = null;

// Session Management
const sessionId = crypto.randomUUID();
let lobbyChannel = null;
const sentInvites = new Set();

// State Management
let state = {
    user: {
        id: 'user',
        name: '',
        gender: '',
        paper: '',
        phone: '',
        lastScore: 0,
        institute: '',
        gmail: '',
        score: 0,
        supabaseId: null,
        avatar: '/avatars/male2.png',
        lastAnswerStatus: null // 'correct', 'wrong', or null
    },
    buddy: null,
    currentQuestionIndex: 0,
    currentQuestions: [],
    timer: null,
    timeLeft: QUESTION_SECONDS,
    isAnswered: false,
    botActions: [],
    isMatchfound: false,
    quizStarted: false,
    isAdvancing: false,
    presenceStatus: 'idle',
    matchTimeout: null,
    authMode: 'signup', // 'signup' or 'login'
    voice: {
        isLocalSpeaking: false,
        isRemoteSpeaking: false,
        isMuted: false
    },
    lobby: {
        onlineUsers: [],
        invitation: null,
        isReady: false,
        buddyReady: false
    }
};

// DOM Elements
const views = {
    onboarding: document.getElementById('onboarding-view'),
    menu: document.getElementById('menu-view'),
    matchmaking: document.getElementById('matchmaking-view'),
    quiz: document.getElementById('quiz-view'),
    results: document.getElementById('results-view')
};

// --- View Transitions ---
function showView(viewName) {
    Object.values(views).forEach(v => v.classList.remove('active'));
    views[viewName].classList.add('active');
}

// --- Real-time Logic ---
function initLobby() {
    lobbyChannel = supabase.channel('global_lobby', {
        config: { presence: { key: sessionId } }
    });

    // All listeners are bound before subscribe(): Supabase rejects presence
    // listeners added afterwards.
    lobbyChannel
        .on('broadcast', { event: 'match-proposal' }, ({ payload }) =>
            handleIncomingInvite(payload)
        )
        .on('broadcast', { event: 'match-accept' }, ({ payload }) => handleInviteAccepted(payload))
        .on('broadcast', { event: 'match-ready' }, ({ payload }) => handleBuddyReady(payload))
        .on('broadcast', { event: 'score-update' }, ({ payload }) => handleScoreUpdate(payload))
        .on('presence', { event: 'sync' }, syncLobby);

    initVoice();

    lobbyChannel.subscribe(status => {
        // Re-announce ourselves after logging in early or reconnecting.
        if (status === 'SUBSCRIBED' && state.user.name) updatePresence(state.presenceStatus);
    });
}

function initVoice() {
    voiceManager = new VoiceManager(lobbyChannel, sessionId, {
        onRemoteStream: stream => {
            const remoteAudio = document.getElementById('remote-audio');
            if (remoteAudio) remoteAudio.srcObject = stream;
        },
        onLocalSpeaking: isSpeaking => {
            if (state.voice.isLocalSpeaking !== isSpeaking) {
                state.voice.isLocalSpeaking = isSpeaking;
                updateVoiceUI();
                renderBuddy();
            }
        },
        onRemoteSpeaking: isSpeaking => {
            if (state.voice.isRemoteSpeaking !== isSpeaking) {
                state.voice.isRemoteSpeaking = isSpeaking;
                renderBuddy();
            }
        }
    });

    const muteBtn = document.getElementById('mute-btn');
    if (muteBtn) {
        muteBtn.onclick = () => {
            const isMuted = voiceManager.toggleMute();
            state.voice.isMuted = isMuted;
            updateVoiceUI();
        };
    }
}

function updateVoiceUI() {
    const indicator = document.getElementById('local-voice-indicator');
    const onIcon = document.getElementById('mic-on-icon');
    const offIcon = document.getElementById('mic-off-icon');
    const muteBtn = document.getElementById('mute-btn');
    const headerBadge = document.getElementById('header-voice-status');

    if (indicator) {
        if (state.voice.isLocalSpeaking) indicator.classList.add('speaking');
        else indicator.classList.remove('speaking');
    }

    if (headerBadge) {
        headerBadge.style.display = voiceManager && voiceManager.localStream ? 'flex' : 'none';
        if (state.voice.isMuted) headerBadge.style.opacity = '0.5';
        else headerBadge.style.opacity = '1';
    }

    if (state.voice.isMuted) {
        onIcon.style.display = 'none';
        offIcon.style.display = 'block';
        muteBtn.classList.add('muted');
    } else {
        onIcon.style.display = 'block';
        offIcon.style.display = 'none';
        muteBtn.classList.remove('muted');
    }
}

// Global initialization
initLobby();

// --- Auth Mode Toggle ---
const toggleLink = document.getElementById('toggle-link');
const toggleText = document.getElementById('toggle-text');
const onboardingForm = document.getElementById('onboarding-form');
const authSubmitBtn = document.getElementById('auth-submit');
const identifierLabel = document.getElementById('identifier-label');
const authError = document.getElementById('auth-error');

toggleLink.addEventListener('click', e => {
    e.preventDefault();
    state.authMode = state.authMode === 'signup' ? 'login' : 'signup';

    if (state.authMode === 'login') {
        onboardingForm.classList.add('onboarding-login-mode');
        toggleText.textContent = "Don't have an account?";
        toggleLink.textContent = 'Sign Up';
        authSubmitBtn.textContent = 'Login';
        identifierLabel.textContent = 'Gmail ID or Phone Number';
        // Remove required attribute from fields that are hidden
        onboardingForm
            .querySelectorAll('.signup-only input, .signup-only select')
            .forEach(el => (el.required = false));
    } else {
        onboardingForm.classList.remove('onboarding-login-mode');
        toggleText.textContent = 'Already have an account?';
        toggleLink.textContent = 'Login';
        authSubmitBtn.textContent = 'Find a Buddy';
        identifierLabel.textContent = 'Gmail ID';
        onboardingForm
            .querySelectorAll('.signup-only input:not(#last-score), .signup-only select')
            .forEach(field => (field.required = true));
    }
    authError.style.display = 'none';
});

// --- Logout / Reset ---
const logoutBtn = document.getElementById('logout-btn');
if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
        if (confirm('Are you sure you want to exit the quiz?')) {
            window.location.reload();
        }
    });
}

// --- Onboarding ---
onboardingForm.addEventListener('submit', async e => {
    e.preventDefault();
    authError.style.display = 'none';

    const btn = document.getElementById('auth-submit');
    const originalText = btn.textContent;
    btn.textContent = state.authMode === 'signup' ? 'Saving...' : 'Logging in...';
    btn.disabled = true;

    if (state.authMode === 'signup') {
        await handleSignup(btn, originalText);
    } else {
        await handleLogin(btn, originalText);
    }
});

async function handleSignup(btn, originalText) {
    state.user.name = document.getElementById('username').value.trim();
    state.user.phone = document.getElementById('phone').value.trim();
    state.user.gmail = document.getElementById('gmail').value.trim();
    state.user.paper = document.getElementById('current-paper').value;
    state.user.lastScore = Number(document.getElementById('last-score').value) || 0;
    state.user.institute = document.getElementById('institute').value;
    state.user.gender = 'unspecified';
    state.user.avatar = '/avatars/male2.png';

    try {
        const user = await createUser(supabase, {
            name: state.user.name,
            gmail: state.user.gmail,
            phone: state.user.phone,
            paper: state.user.paper,
            last_score: state.user.lastScore,
            institute: state.user.institute,
            gender: state.user.gender,
            final_score: 0
        });
        state.user.supabaseId = user.id;
        proceedToMenu();
    } catch (err) {
        console.error('Error saving to Supabase:', err);
        authError.textContent = 'Error creating account. Please try again.';
        authError.style.display = 'block';
    } finally {
        btn.textContent = originalText;
        btn.disabled = false;
    }
}

async function handleLogin(btn, originalText) {
    const identifier = document.getElementById('gmail').value.trim();

    try {
        const data = await findUser(supabase, identifier);

        if (data) {
            // Populate state from retrieved user
            state.user.supabaseId = data.id;
            state.user.name = data.name;
            state.user.gmail = data.gmail;
            state.user.phone = data.phone;
            state.user.paper = data.paper;
            state.user.lastScore = data.last_score;
            state.user.institute = data.institute;
            state.user.gender = data.gender || 'unspecified';
            state.user.avatar =
                data.gender === 'female' ? '/avatars/female2.png' : '/avatars/male2.png';

            proceedToMenu();
        } else {
            authError.textContent = 'Account not found. Use Gmail or Phone used during signup.';
            authError.style.display = 'block';
        }
    } catch (err) {
        console.error('Error logging in:', err);
        authError.textContent = 'Login connection failed. Please try again.';
        authError.style.display = 'block';
    } finally {
        btn.textContent = originalText;
        btn.disabled = false;
    }
}

function proceedToMenu() {
    updatePaperSpecificUI();
    showView('menu');

    // Update Menu UI
    document.getElementById('menu-username').textContent = state.user.name;
    document.getElementById('menu-user-paper').textContent = state.user.paper;

    // Set presence to IDLE
    updatePresence('idle');

    // Bind Menu Buttons
    const startBtn = document.getElementById('main-play-btn');
    startBtn.onclick = () => showChoiceMenu();
}

function showChoiceMenu() {
    document.getElementById('choice-modal').style.display = 'flex';
}
// Also used by inline handlers in the markup.
window.showChoiceMenu = showChoiceMenu;

function closeModal(id) {
    document.getElementById(id).style.display = 'none';
}
// Also used by inline handlers in the markup.
window.closeModal = closeModal;

// Bind Choice Options
document.getElementById('choose-quick').onclick = () => {
    closeModal('choice-modal');
    startQuickMatch();
};

document.getElementById('choose-lobby').onclick = () => {
    closeModal('choice-modal');
    startLobbyMatch();
};

function startQuickMatch() {
    clearTimeout(state.matchTimeout);
    state.isMatchfound = false;
    showView('matchmaking');
    document.getElementById('radar-container').style.display = 'block';
    document.getElementById('lobby-container').style.display = 'none';

    updatePresence('searching');
    searchForRealPlayer();

    // Bot fallback after 10s
    state.matchTimeout = setTimeout(() => {
        if (state.isMatchfound) return;
        setupBuddy();
        document.querySelector('.radar-status').textContent = 'Buddy Found!';
        document
            .getElementById('radar-subtitle')
            .replaceChildren('Matched with ', el('strong', '', state.buddy.name), ' (Bot)');
        state.matchTimeout = setTimeout(() => startQuiz(), 2000);
    }, 10000);
}

function startLobbyMatch() {
    clearTimeout(state.matchTimeout);
    showView('matchmaking');
    document.getElementById('radar-container').style.display = 'none';
    document.getElementById('lobby-container').style.display = 'block';

    updatePresence('searching');
    syncLobby();
}

function updatePresence(status) {
    state.presenceStatus = status;
    if (lobbyChannel) {
        lobbyChannel.track({
            name: state.user.name,
            paper: state.user.paper,
            status: status,
            sessionId: sessionId,
            avatar: state.user.avatar,
            joined_at: new Date().toISOString()
        });
    }
}

function updatePaperSpecificUI() {
    const paper = state.user.paper;
    const paperNames = {
        TX: 'Taxation',
        FM: 'Financial Management',
        AFM: 'Advanced Financial Management',
        PM: 'Performance Management',
        APM: 'Advanced Performance Management',
        AA: 'Audit and Assurance',
        FR: 'Financial Reporting',
        SBR: 'Strategic Business Reporting',
        MA: 'Management Accounting',
        FA: 'Financial Accounting',
        BT: 'Business and Technology',
        LW: 'Corporate and Business Law',
        SBL: 'Strategic Business Leader'
    };
    const paperName = paperNames[paper] || paper;

    const onboardingSubtitle = document.getElementById('onboarding-subtitle');
    if (onboardingSubtitle) {
        onboardingSubtitle.textContent = `Ace your ${paperName.toLowerCase()} exam with a companion.`;
    }

    const matchmakingSubtitle = document.getElementById('matchmaking-subtitle');
    if (matchmakingSubtitle) {
        matchmakingSubtitle.textContent = `Matching you with a ${paperName.toLowerCase()} expert.`;
    }
}

document.getElementById('current-paper').addEventListener('change', e => {
    state.user.paper = e.target.value;
    updatePaperSpecificUI();
});

function setupBuddy() {
    const selected = bots[Math.floor(Math.random() * bots.length)];

    state.buddy = {
        id: 'buddy-1',
        ...selected,
        score: 0,
        status: 'Thinking...',
        isReal: false,
        lastAnswerStatus: null
    };
}

function searchForRealPlayer() {
    if (!lobbyChannel) return;
    const presenceState = lobbyChannel.presenceState();
    const candidates = [];

    Object.entries(presenceState).forEach(([id, presences]) => {
        if (id === sessionId) return;
        presences.forEach(p => {
            // Target users who are IDLE or SEARCHING (anyone online)
            if (p.status === 'idle' || p.status === 'searching') {
                candidates.push({ sessionId: id, ...p });
            }
        });
    });

    if (candidates.length > 0) {
        const target = candidates[Math.floor(Math.random() * candidates.length)];
        sendProposal(target.sessionId);
    }
}

function sendProposal(targetId) {
    sentInvites.add(targetId);
    lobbyChannel.send({
        type: 'broadcast',
        event: 'match-proposal',
        payload: {
            targetId,
            senderId: sessionId,
            senderName: state.user.name,
            senderPaper: state.user.paper,
            senderAvatar: state.user.avatar
        }
    });
}

function syncLobby() {
    if (!lobbyChannel) return;
    const presenceState = lobbyChannel.presenceState();
    const users = [];

    Object.entries(presenceState).forEach(([id, presences]) => {
        if (id === sessionId) return;
        presences.forEach(p => {
            // Show users who are IDLE or SEARCHING
            if (p.status === 'idle' || p.status === 'searching') {
                users.push({
                    sessionId: id,
                    name: safeText(p.name),
                    paper: safeText(p.paper, 10),
                    avatar: safeAvatar(p.avatar)
                });
            }
        });
    });

    state.lobby.onlineUsers = users;
    renderLobby();

    // Update Menu stats online count
    const menuCount = document.getElementById('menu-online-count');
    if (menuCount) menuCount.textContent = users.length + 1; // +1 for self
}

function renderLobby() {
    const list = document.getElementById('lobby-list');
    const count = document.querySelector('.online-count');
    if (!list) return;

    count.textContent = `${state.lobby.onlineUsers.length} Players Online`;

    if (state.lobby.onlineUsers.length === 0) {
        list.innerHTML = `
            <div class="lobby-empty">
                <div class="radar-mini"></div>
                <p>Waiting for students to join...</p>
                <button class="btn secondary" onclick="startAIQuiz()" style="margin-top: 1rem;">Study with AI Buddy</button>
            </div>
        `;
        return;
    }

    list.replaceChildren(...state.lobby.onlineUsers.map(renderLobbyCard));
}

function renderLobbyCard(user) {
    const isSamePaper = user.paper === state.user.paper;
    const card = el('div', `user-card ${isSamePaper ? 'same-paper' : ''}`);

    const avatar = el('img', 'avatar');
    avatar.src = user.avatar;

    const meta = el('div', 'user-meta');
    meta.append(el('span', 'voice-tag', '🎙️ Audio Available'));
    const info = el('div', 'info');
    info.append(
        el('span', 'name', user.name),
        el('span', 'paper', `${user.paper} ${isSamePaper ? '⭐' : ''}`),
        meta
    );

    const invite = el('button', 'btn primary invite-btn', 'Invite');
    invite.onclick = () => sendInvite(user.sessionId);

    card.append(avatar, info, invite);
    return card;
}

function sendInvite(targetId) {
    const target = state.lobby.onlineUsers.find(u => u.sessionId === targetId);
    if (!target) return;

    sendProposal(targetId);
    document.getElementById('matchmaking-subtitle').textContent = `Inviting ${target.name}...`;
}

function handleIncomingInvite(payload) {
    if (payload?.targetId !== sessionId) return;
    // Ignore invites before sign-in, or once we are matched or playing.
    if (!state.user.name || state.quizStarted || state.buddy) return;
    state.lobby.invitation = {
        senderId: payload.senderId,
        senderName: safeText(payload.senderName),
        senderPaper: safeText(payload.senderPaper, 10),
        senderAvatar: safeAvatar(payload.senderAvatar)
    };

    const modal = document.getElementById('invite-modal');
    document.getElementById('inviter-name').textContent = state.lobby.invitation.senderName;
    document.getElementById('inviter-paper').textContent = state.lobby.invitation.senderPaper;
    modal.style.display = 'flex';

    document.getElementById('accept-invite').onclick = () => acceptInvite();
    document.getElementById('decline-invite').onclick = () => {
        modal.style.display = 'none';
        state.lobby.invitation = null;
    };
}

function acceptInvite() {
    const invitation = state.lobby.invitation;
    if (!invitation || state.buddy) return;

    document.getElementById('invite-modal').style.display = 'none';

    lobbyChannel.send({
        type: 'broadcast',
        event: 'match-accept',
        payload: {
            targetId: invitation.senderId,
            senderId: sessionId,
            senderName: state.user.name,
            senderAvatar: state.user.avatar
        }
    });

    setupStudyRoom(invitation.senderId, invitation.senderName, invitation.senderAvatar, false);
}

function handleInviteAccepted(payload) {
    const isMatched = state.quizStarted || Boolean(state.buddy);
    if (!isExpectedAccept(payload, { sessionId, sentInvites, isMatched })) return;
    setupStudyRoom(
        payload.senderId,
        safeText(payload.senderName),
        safeAvatar(payload.senderAvatar),
        true
    );
}

function setupStudyRoom(buddyId, buddyName, buddyAvatar, isInitiator) {
    state.isMatchfound = true;
    clearTimeout(state.matchTimeout);
    state.buddy = {
        id: buddyId,
        sessionId: buddyId,
        name: buddyName,
        avatar: buddyAvatar,
        score: 0,
        status: 'Waiting...',
        isReal: true,
        lastAnswerStatus: null
    };

    // Quick matches and menu invites arrive on other screens, so switch first.
    showView('matchmaking');
    document.getElementById('radar-container').style.display = 'none';
    document.getElementById('lobby-container').style.display = 'block';

    // Update UI to Ready State
    document.getElementById('lobby-list').style.display = 'none';
    document.querySelector('.lobby-header').style.display = 'none';
    const readyCard = document.getElementById('match-ready-container');
    readyCard.style.display = 'block';

    document.querySelector('#local-ready-player img').src = state.user.avatar;
    document.querySelector('#remote-ready-player img').src = state.buddy.avatar;
    document.getElementById('buddy-ready-name').textContent = state.buddy.name;

    // Start Voice
    if (voiceManager) {
        // Only the inviter sends the offer, so the two sides never collide.
        voiceManager
            .connect(buddyId, isInitiator)
            .then(() => {
                document.getElementById('voice-controls').style.display = 'flex';
                updateVoiceUI();
            })
            .catch(err => console.warn('Voice chat unavailable:', err));
    }

    const startBtn = document.getElementById('start-game-btn');
    startBtn.disabled = false;
    startBtn.onclick = () => {
        startBtn.disabled = true;
        state.lobby.isReady = true;
        document.querySelector('#local-ready-player .ready-tag').classList.add('active');

        lobbyChannel.send({
            type: 'broadcast',
            event: 'match-ready',
            payload: { targetId: buddyId, senderId: sessionId }
        });

        checkBothReady();
    };
}

function handleBuddyReady(payload) {
    if (payload?.targetId !== sessionId || payload.senderId !== state.buddy?.sessionId) return;
    state.lobby.buddyReady = true;
    const tag = document.getElementById('buddy-ready-status');
    tag.textContent = 'READY';
    tag.classList.add('active');
    checkBothReady();
}

function checkBothReady() {
    if (state.lobby.isReady && state.lobby.buddyReady) {
        setTimeout(() => startQuiz(), 1000);
    }
}

window.startAIQuiz = function () {
    setupBuddy(); // Initialize a bot
    startQuiz();
};

function handleScoreUpdate(payload) {
    const update = parseScoreUpdate(payload, state.buddy?.sessionId);
    if (!update) return;

    state.buddy.score = update.score;
    if (update.hasAnswered) state.buddy.answeredIndex = update.questionIndex;
    if (update.questionIndex === state.currentQuestionIndex) {
        state.buddy.status = update.hasAnswered ? 'Answered!' : 'Thinking...';
        state.buddy.lastAnswerStatus = update.lastAnswerStatus;
    }
    // Render only: replying with our own update would loop between the clients.
    if (state.quizStarted) {
        renderScores();
        checkBothAnswered();
    }
}

function startQuiz() {
    if (state.quizStarted) return;
    state.quizStarted = true;
    clearTimeout(state.matchTimeout);

    const paper = state.user.paper;
    if (paper === 'FM' || paper === 'AFM') {
        state.currentQuestions = questionPools.FM;
    } else if (paper === 'PM' || paper === 'APM') {
        state.currentQuestions = questionPools.PM;
    } else if (paper === 'AA') {
        state.currentQuestions = questionPools.AA;
    } else if (paper === 'FR' || paper === 'SBR') {
        state.currentQuestions = questionPools.FR;
    } else {
        state.currentQuestions = questionPools.TX;
    }

    updatePresence('in-game');

    showView('quiz');
    renderQuestion();
}

function renderQuestion() {
    state.isAnswered = false;
    state.user.lastAnswerStatus = null;
    state.isAdvancing = false;
    // A live buddy may already have answered this question.
    if (state.buddy.answeredIndex !== state.currentQuestionIndex) {
        state.buddy.lastAnswerStatus = null;
        state.buddy.status = 'Thinking...';
    }
    state.timeLeft = QUESTION_SECONDS;

    const question = state.currentQuestions[state.currentQuestionIndex];
    if (!question) {
        finishQuiz();
        return;
    }

    const container = document.getElementById('question-container');
    container.innerHTML = '';

    container.classList.remove('question-slide');
    void container.offsetWidth;
    container.classList.add('question-slide');

    document.getElementById('question-counter').textContent =
        `Question ${state.currentQuestionIndex + 1}/${state.currentQuestions.length}`;
    document.documentElement.style.setProperty(
        '--progress',
        `${((state.currentQuestionIndex + 1) / state.currentQuestions.length) * 100}%`
    );

    const qText = document.createElement('h2');
    qText.className = 'question-text';
    qText.textContent = question.text;
    container.appendChild(qText);

    if (question.type === 'mcq' || question.type === 'multi-select') {
        renderMCQ(container, question);
    } else if (question.type === 'categorization') {
        renderCategorization(container, question);
    } else if (question.type === 'input') {
        renderInput(container);
    }

    renderBuddy();
    startTimer();
    simulateBuddy();
}

function renderMCQ(container, question) {
    const isMulti = question.type === 'multi-select';
    const grid = document.createElement('div');
    grid.className = 'choices-grid';

    const selectedChoices = new Set();
    Object.entries(question.choices).forEach(([key, val]) => {
        const btn = document.createElement('button');
        btn.className = 'choice-btn';
        btn.dataset.key = key;
        btn.append(el('span', 'choice-letter', key), ' ', el('span', '', val));
        btn.onclick = () => {
            if (state.isAnswered) return;
            if (isMulti) {
                btn.classList.toggle('selected');
                btn.classList.contains('selected')
                    ? selectedChoices.add(key)
                    : selectedChoices.delete(key);
            } else {
                handleAnswer(key, btn);
            }
        };
        grid.appendChild(btn);
    });
    container.appendChild(grid);
    if (isMulti) {
        const submitBtn = document.createElement('button');
        submitBtn.className = 'btn primary submit-multi-btn';
        submitBtn.textContent = 'Submit Answer';
        submitBtn.onclick = () => {
            if (selectedChoices.size === 0) return;
            handleAnswer(Array.from(selectedChoices).sort(), null);
        };
        container.appendChild(submitBtn);
    }
}

function renderCategorization(container, question) {
    const table = document.createElement('table');
    table.className = 'cat-table';
    const header = document.createElement('tr');
    header.innerHTML = `<th>Item</th><th>Action</th>`;
    table.appendChild(header);
    const userChoices = {};
    question.items.forEach(item => {
        const row = document.createElement('tr');
        const itemCell = document.createElement('td');
        itemCell.textContent = item.text;
        const actionCell = document.createElement('td');
        const optGrid = document.createElement('div');
        optGrid.className = 'cat-options';
        question.options.forEach(opt => {
            const optBtn = document.createElement('button');
            optBtn.className = 'cat-option-btn';
            optBtn.textContent = opt;
            optBtn.onclick = () => {
                const siblings = optGrid.querySelectorAll('.cat-option-btn');
                siblings.forEach(s => s.classList.remove('selected'));
                optBtn.classList.add('selected');
                userChoices[item.id] = opt;
                if (Object.keys(userChoices).length === question.items.length) {
                    handleCategorizationAnswer(userChoices);
                }
            };
            optGrid.appendChild(optBtn);
        });
        actionCell.appendChild(optGrid);
        row.appendChild(itemCell);
        row.appendChild(actionCell);
        table.appendChild(row);
    });
    container.appendChild(table);
}

function renderInput(container) {
    const wrapper = document.createElement('div');
    wrapper.className = 'input-container';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'input-field';
    input.placeholder = 'Value...';
    const submit = document.createElement('button');
    submit.className = 'btn primary';
    submit.textContent = 'Submit';
    submit.onclick = () => handleAnswer(input.value.trim(), input);
    wrapper.appendChild(input);
    wrapper.appendChild(submit);
    container.appendChild(wrapper);
}

function handleAnswer(choiceId, element) {
    if (state.isAnswered) return;
    state.isAnswered = true;
    const question = state.currentQuestions[state.currentQuestionIndex];
    const isCorrect = isCorrectAnswer(question, choiceId);
    if (isCorrect) {
        state.user.lastAnswerStatus = 'correct';
        state.user.score += calculatePoints(state.timeLeft);
        if (element) element.classList.add('correct');
        if (Array.isArray(question.answer)) {
            const btns = document.querySelectorAll('.choice-btn');
            btns.forEach(b => {
                if (question.answer.includes(b.dataset.key)) b.classList.add('correct');
            });
        }
    } else {
        state.user.lastAnswerStatus = 'wrong';
        state.user.score -= WRONG_ANSWER_PENALTY;
        if (element) element.classList.add('wrong');
        const btns = document.querySelectorAll('.choice-btn');
        btns.forEach(b => {
            const isCorrectOption = Array.isArray(question.answer)
                ? question.answer.includes(b.dataset.key)
                : b.dataset.key === question.answer;
            if (isCorrectOption) b.classList.add('correct');
            else if (b.classList.contains('selected') || b === element) b.classList.add('wrong');
        });
    }
    renderScores();
    broadcastScore();
    checkBothAnswered();
}

function handleCategorizationAnswer(choices) {
    if (state.isAnswered) return;
    state.isAnswered = true;
    const question = state.currentQuestions[state.currentQuestionIndex];
    let correctCount = 0;
    question.items.forEach(item => {
        if (choices[item.id] === item.answer) correctCount++;
    });
    if (correctCount === question.items.length) {
        state.user.lastAnswerStatus = 'correct';
        state.user.score += calculatePoints(state.timeLeft);
    } else {
        state.user.lastAnswerStatus = 'wrong';
        state.user.score -= WRONG_ANSWER_PENALTY;
    }
    renderScores();
    broadcastScore();
    checkBothAnswered();
}

function checkBothAnswered() {
    if (state.isAnswered && state.buddy.answeredIndex === state.currentQuestionIndex)
        nextQuestion();
}

function nextQuestion() {
    if (state.isAdvancing) return;
    state.isAdvancing = true;
    if (state.timer) clearInterval(state.timer);
    stopBotSimulation();
    setTimeout(() => {
        state.currentQuestionIndex++;
        if (state.currentQuestionIndex < state.currentQuestions.length) renderQuestion();
        else finishQuiz();
    }, 2000);
}

function renderBuddy() {
    const list = document.getElementById('competitors-list');
    const players = [
        { ...state.user, isUser: true },
        { ...state.buddy, isUser: false }
    ].sort((a, b) => b.score - a.score);
    list.replaceChildren(...players.map(renderCompetitor));
}

function renderCompetitor(player) {
    let statusClass = '';
    if (player.status === 'Thinking...') statusClass = 'thinking';
    if (player.lastAnswerStatus === 'correct') statusClass = 'correct';
    if (player.lastAnswerStatus === 'wrong') statusClass = 'wrong';
    const isSpeaking = player.isUser ? state.voice.isLocalSpeaking : state.voice.isRemoteSpeaking;

    const avatarWrapper = el('div', `comp-avatar-wrapper ${isSpeaking ? 'speaking' : ''}`);
    const avatar = el('img', 'comp-avatar');
    avatar.src = player.avatar;
    avatarWrapper.append(avatar, el('div', `status-dot ${statusClass}`));

    const name = el('span', 'comp-name', player.name || 'You');
    if (player.isUser) {
        const { paper, lastScore, institute } = state.user;
        name.append(' ', el('span', 'user-details', `(${paper} | ${lastScore}% | ${institute})`));
    }
    const userStatus = state.isAnswered ? 'Answered' : 'Thinking...';
    const info = el('div', 'comp-info');
    info.append(name, el('span', 'comp-status', player.isUser ? userStatus : player.status));

    const item = el('div', `competitor-item ${player.isUser ? 'user' : ''}`);
    item.append(avatarWrapper, info, el('div', 'comp-score', player.score));
    return item;
}

function renderScores() {
    document.getElementById('user-score-header').textContent = state.user.score;
    document.getElementById('buddy-score-header').textContent = state.buddy.score;
    renderBuddy();
}

function broadcastScore() {
    if (!state.buddy.isReal || !lobbyChannel) return;
    lobbyChannel.send({
        type: 'broadcast',
        event: 'score-update',
        payload: {
            sessionId,
            questionIndex: state.currentQuestionIndex,
            score: state.user.score,
            status: state.isAnswered ? 'Answered!' : 'Thinking...',
            lastAnswerStatus: state.user.lastAnswerStatus
        }
    });
}

function simulateBuddy() {
    if (state.buddy.isReal) return;
    state.buddy.status = 'Thinking...';
    state.botActions.forEach(timeout => clearTimeout(timeout));
    state.botActions = [];
    const thinkingTime = (Math.random() * 80 + 10) * 1000;
    const action = setTimeout(() => {
        const isCorrect = Math.random() < state.buddy.skillLevel;
        if (isCorrect) {
            state.buddy.lastAnswerStatus = 'correct';
            const botTimeLeft = QUESTION_SECONDS - thinkingTime / 1000;
            state.buddy.score += calculatePoints(botTimeLeft);
        } else {
            state.buddy.lastAnswerStatus = 'wrong';
            state.buddy.score -= WRONG_ANSWER_PENALTY;
        }
        state.buddy.status = 'Answered!';
        state.buddy.answeredIndex = state.currentQuestionIndex;
        renderScores();
        checkBothAnswered();
    }, thinkingTime);
    state.botActions.push(action);
}

function stopBotSimulation() {
    state.botActions.forEach(timeout => clearTimeout(timeout));
    state.botActions = [];
}

function startTimer() {
    const circle = document.getElementById('timer-circle');
    const text = document.getElementById('timer-text');
    const radius = 45;
    const circumference = 2 * Math.PI * radius;
    circle.style.strokeDasharray = `${circumference} ${circumference}`;
    if (state.timer) clearInterval(state.timer);
    state.timer = setInterval(() => {
        state.timeLeft -= 1;
        text.textContent = state.timeLeft;
        const offset = circumference - (state.timeLeft / QUESTION_SECONDS) * circumference;
        circle.style.strokeDashoffset = offset;
        if (state.timeLeft <= 0) {
            clearInterval(state.timer);
            nextQuestion();
        }
    }, 1000);
}

async function finishQuiz() {
    if (voiceManager) {
        voiceManager.stop();
        document.getElementById('voice-controls').style.display = 'none';
    }
    showView('results');
    const finalLeaderboard = document.getElementById('final-leaderboard');
    const sorted = [
        { ...state.user, isUser: true },
        { ...state.buddy, isUser: false }
    ].sort((a, b) => b.score - a.score);
    finalLeaderboard.replaceChildren(
        ...sorted.map((player, index) => {
            const hero = el('div', 'hero-info');
            hero.append(
                el('span', 'rank', `#${index + 1}`),
                el('span', 'hero-name', player.name || 'You')
            );
            const item = el('div', `rank-item ${index === 0 ? 'winner' : ''}`);
            item.append(hero, el('span', 'hero-score', player.score));
            return item;
        })
    );
    if (state.user.supabaseId) {
        try {
            await saveFinalScore(supabase, state.user.supabaseId, state.user.score);
        } catch (err) {
            console.error('Error updating final score:', err);
        }
    }
}
