const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const MODES = {
    hell: { name: '헬 모드', qTime: 15, aTime: 20 },
    normal: { name: '일반 모드', qTime: 50, aTime: 90 },
    serious: { name: '엄근진 모드', qTime: 180, aTime: 240 }
};

let roomSettings = {
    mode: 'normal',
    maxPlayers: 10
};

// { socketId, userId, isHost, active, joinedMidGame, eligibleFromPartIndex }
let players = [];
let reservedIds = new Set();
let isGameRunning = false;

// 단계: 'lobby' | 'question_write' | 'answer_vote' | 'round_result' | 'game_over'
let phase = 'lobby';
let submittedQuestions = [];
let shuffledQuestions = [];
let currentQuestionIndex = 0;

// 파트별 투표 기록: partIndex -> Map(voterId -> { targetId, reason })
let votesByPart = [];
let finishedParts = [];

// 현재 타이머 동안 입력 중인 초안(시간 만료 시 자동 반영용): voterId -> { targetId, reason }
let draftVotes = new Map();

let timerInterval = null;
let timeLeft = 0;

function shuffleArray(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

// 지정된 음슴체 변환 대상 어미/표현만 변환하고 그 외에는 원문 유지
function toEumseumche(rawText) {
    let text = (rawText || '').trim();
    if (!text) return '이유 없음';

    // 문장 끝 마침표/느낌표/물음표/물결만 가볍게 정리
    text = text.replace(/[.!?~]+$/g, '').trim();
    if (!text) return '이유 없음';

    // '~은데'로 끝나는 표현은 변환하지 않고 그대로 유지
    if (/은데$/.test(text)) {
        return text;
    }

    // 긴 구문 및 특정 어미 우선 매칭 (임의 글자 받침 강제 부착 제거)
    const exactRules = [
        // '~여워 / ~여움' 계열
        [/여워요$/g, '여움'],
        [/여워$/g, '여움'],
        [/여워서요$/g, '여움'],
        [/여워서$/g, '여움'],

        // '~보여 / ~보임' 계열
        [/할 거 같아 보여요$/g, '할 것 같아 보임'],
        [/될 거 같아 보여요$/g, '될 것 같아 보임'],
        [/같아 보여요$/g, '같아 보임'],
        [/보여요$/g, '보임'],
        [/할 거 같아 보여$/g, '할 것 같아 보임'],
        [/될 거 같아 보여$/g, '될 것 같아 보임'],
        [/같아 보여$/g, '같아 보임'],
        [/보여$/g, '보임'],

        // '~러워 / ~러움' 계열
        [/스러워요$/g, '스러움'],
        [/러워요$/g, '러움'],
        [/스러워$/g, '스러움'],
        [/러워$/g, '러움'],
        [/스러워서$/g, '스러움'],
        [/러워서$/g, '러움'],
        [/스러워서요$/g, '스러움'],
        [/러워서요$/g, '러움'],

        // '~서 / ~서요' 계열
        [/할 거 같아서요$/g, '할 것 같음'],
        [/될 거 같아서요$/g, '될 것 같음'],
        [/인 거 같아서요$/g, '인 것 같음'],
        [/거 같아서요$/g, '것 같음'],
        [/것 같아서요$/g, '것 같음'],
        [/같아서요$/g, '같음'],
        [/해서요$/g, '함'],
        [/돼서요$/g, '됨'],
        [/라서요$/g, '임'],
        [/이어서요$/g, '임'],
        [/여서요$/g, '임'],

        [/할 거 같아서$/g, '할 것 같음'],
        [/될 거 같아서$/g, '될 것 같음'],
        [/인 거 같아서$/g, '인 것 같음'],
        [/거 같아서$/g, '것 같음'],
        [/것 같아서$/g, '것 같음'],
        [/같아서$/g, '같음'],
        [/해서$/g, '함'],
        [/돼서$/g, '됨'],
        [/라서$/g, '임'],
        [/이어서$/g, '임'],
        [/여서$/g, '임'],

        // '~다 / ~이다 / ~거다' 계열
        [/할 거다$/g, '할 것 같음'],
        [/될 거다$/g, '될 것 같음'],
        [/인 거다$/g, '임'],
        [/거다$/g, '임'],
        [/것이다$/g, '임'],
        [/이다$/g, '임'],
        [/한다$/g, '함'],
        [/된다$/g, '됨'],
        [/있다$/g, '있음'],
        [/없다$/g, '없음'],
        [/같다$/g, '같음'],

        // 반말 표현
        [/할 거 같아$/g, '할 것 같음'],
        [/될 거 같아$/g, '될 것 같음'],
        [/인 거 같아$/g, '인 것 같음'],
        [/거 같아$/g, '것 같음'],
        [/것 같아$/g, '것 같음'],
        [/같아$/g, '같음'],
        [/했어$/g, '함'],
        [/됐어$/g, '됨'],
        [/안 돼$/g, '안 됨'],
        [/없어$/g, '없음'],
        [/있어$/g, '있음'],
        [/아니야$/g, '아님'],
        [/이야$/g, '임'],
        [/야$/g, '임'],
        [/거든$/g, '임'],
        [/잖아$/g, '임'],
        [/더라$/g, '더라'],
        [/지$/g, '임'],
        [/해$/g, '함'],

        // 존댓말 표현
        [/할 거 같아요$/g, '할 것 같음'],
        [/될 거 같아요$/g, '될 것 같음'],
        [/거 같아요$/g, '것 같음'],
        [/것 같아요$/g, '것 같음'],
        [/같아요$/g, '같음'],
        [/해요$/g, '함'],
        [/예요$/g, '임'],
        [/이에요$/g, '임'],
        [/네요$/g, '네'],
        [/거든요$/g, '임'],
        [/잖아요$/g, '임'],
        [/더라고요$/g, '더라'],
        [/습니다$/g, '음'],
        [/입니다$/g, '임'],
        [/합니다$/g, '함'],
        [/돼요$/g, '됨'],
        [/안 돼요$/g, '안 됨'],
        [/있어요$/g, '있음'],
        [/없어요$/g, '없음']
    ];

    for (const [pattern, replacement] of exactRules) {
        if (pattern.test(text)) {
            text = text.replace(pattern, replacement);
            break;
        }
    }

    return text.trim() || '이유 없음';
}

function getActivePlayers() {
    return players.filter(p => p.active);
}

function getEligibleQuestionWriters() {
    return getActivePlayers().filter(p => !p.joinedMidGame);
}

function getEligibleVotersForCurrentPart() {
    return getActivePlayers().filter(p => currentQuestionIndex >= p.eligibleFromPartIndex);
}

function clearGameTimer() {
    if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
    }
}

function resetRoomCompletely() {
    clearGameTimer();
    players = [];
    reservedIds.clear();
    isGameRunning = false;
    phase = 'lobby';
    submittedQuestions = [];
    shuffledQuestions = [];
    currentQuestionIndex = 0;
    votesByPart = [];
    finishedParts = [];
    draftVotes = new Map();
    timeLeft = 0;
}

function returnToLobbyCleanly() {
    clearGameTimer();
    isGameRunning = false;
    phase = 'lobby';
    submittedQuestions = [];
    shuffledQuestions = [];
    currentQuestionIndex = 0;
    votesByPart = [];
    finishedParts = [];
    draftVotes = new Map();
    reservedIds.clear();

    players = players.filter(p => p.active);
    players.forEach(p => {
        p.joinedMidGame = false;
        p.eligibleFromPartIndex = 0;
    });

    if (players.length > 0 && !players.some(p => p.isHost)) {
        players[0].isHost = true;
    }

    io.emit('returnedToLobby');
    broadcastLobbyState();
}

function broadcastLobbyState() {
    const activeList = getActivePlayers();
    io.emit('lobbyState', {
        players: activeList,
        settings: roomSettings,
        modeInfo: MODES[roomSettings.mode],
        isGameRunning
    });
}

function buildRoundResult(questionObj, voteMap) {
    const tallyMap = new Map();

    for (const vote of voteMap.values()) {
        if (!tallyMap.has(vote.targetId)) {
            tallyMap.set(vote.targetId, {
                targetId: vote.targetId,
                count: 0,
                reasons: []
            });
        }
        const entry = tallyMap.get(vote.targetId);
        entry.count += 1;
        entry.reasons.push(toEumseumche(vote.reason));
    }

    const sortedList = Array.from(tallyMap.values())
        .filter(item => item.count > 0)
        .sort((a, b) => b.count - a.count);

    const maxVotes = sortedList.length > 0 ? sortedList[0].count : 0;

    // 이유(답변) 노출 순서와 최다 득표자 표시 플래그 구성
    const results = sortedList.map(item => ({
        targetId: item.targetId,
        count: item.count,
        isTopVoted: maxVotes > 0 && item.count === maxVotes,
        reasons: shuffleArray(item.reasons)
    }));

    return {
        partNumber: currentQuestionIndex + 1,
        totalParts: shuffledQuestions.length,
        question: questionObj.text,
        results
    };
}

function startAnswerPhase() {
    clearGameTimer();
    phase = 'answer_vote';
    draftVotes = new Map();
    timeLeft = MODES[roomSettings.mode].aTime;

    const currentQ = shuffledQuestions[currentQuestionIndex];
    const activeList = getActivePlayers();
    const activeIds = activeList.map(ap => ap.userId);

    activeList.forEach(p => {
        const canVote = currentQuestionIndex >= p.eligibleFromPartIndex;
        io.to(p.socketId).emit('answerPhaseStarted', {
            partNumber: currentQuestionIndex + 1,
            totalParts: shuffledQuestions.length,
            question: currentQ.text,
            timeLeft,
            modeName: MODES[roomSettings.mode].name,
            activePlayers: activeIds,
            canVote
        });
    });

    const eligibleCount = getEligibleVotersForCurrentPart().length;
    const partVoteMap = votesByPart[currentQuestionIndex] || new Map();
    io.emit('updateVoteCount', {
        voted: partVoteMap.size,
        total: eligibleCount
    });

    timerInterval = setInterval(() => {
        timeLeft--;
        io.emit('timerTick', timeLeft);

        if (timeLeft <= 0) {
            finishAnswerPhase();
        }
    }, 1000);
}

// 시간 만료 시 작성 중이던 초안(대상 + 이유)까지 자동 투표 반영
function flushDraftVotesOnTimeout() {
    const partVoteMap = votesByPart[currentQuestionIndex];
    if (!partVoteMap) return;

    const activeIds = new Set(getActivePlayers().map(p => p.userId));
    const eligibleVoters = getEligibleVotersForCurrentPart();

    eligibleVoters.forEach(voter => {
        if (partVoteMap.has(voter.userId)) return;

        const draft = draftVotes.get(voter.userId);
        if (!draft || !draft.targetId) return;
        if (draft.targetId === voter.userId) return;
        if (!activeIds.has(draft.targetId)) return;

        partVoteMap.set(voter.userId, {
            targetId: draft.targetId,
            reason: (draft.reason || '').trim() || '이유 없음'
        });
    });
}

function finishAnswerPhase() {
    clearGameTimer();
    if (phase !== 'answer_vote') return;

    flushDraftVotesOnTimeout();
    draftVotes = new Map();

    phase = 'round_result';
    const currentQ = shuffledQuestions[currentQuestionIndex];
    const partVoteMap = votesByPart[currentQuestionIndex] || new Map();
    const roundResult = buildRoundResult(currentQ, partVoteMap);
    finishedParts.push(roundResult);

    io.emit('roundResultPublished', roundResult);
}

function finishQuestionPhase() {
    clearGameTimer();
    if (phase !== 'question_write') return;

    // 제출된 질문 순서를 확실하게 랜덤으로 섞음
    shuffledQuestions = shuffleArray(submittedQuestions);
    votesByPart = shuffledQuestions.map(() => new Map());
    currentQuestionIndex = 0;

    if (shuffledQuestions.length === 0) {
        endGame();
        return;
    }

    startAnswerPhase();
}

function endGame() {
    clearGameTimer();
    phase = 'game_over';
    isGameRunning = false;
    draftVotes = new Map();

    io.emit('gameEnded', {
        parts: finishedParts
    });
}

function startQuestionRound() {
    clearGameTimer();
    phase = 'question_write';
    isGameRunning = true;
    submittedQuestions = [];
    shuffledQuestions = [];
    votesByPart = [];
    currentQuestionIndex = 0;
    finishedParts = [];
    draftVotes = new Map();
    timeLeft = MODES[roomSettings.mode].qTime;

    players = players.filter(p => p.active);
    const activeList = getActivePlayers();

    reservedIds.clear();
    activeList.forEach(p => {
        p.joinedMidGame = false;
        p.eligibleFromPartIndex = 0;
        reservedIds.add(p.userId);
    });

    const writers = getEligibleQuestionWriters();

    io.emit('roundStarted', {
        timeLeft,
        totalPlayers: writers.length,
        modeName: MODES[roomSettings.mode].name
    });

    timerInterval = setInterval(() => {
        timeLeft--;
        io.emit('timerTick', timeLeft);

        if (timeLeft <= 0) {
            finishQuestionPhase();
        }
    }, 1000);
}

io.on('connection', (socket) => {
    console.log('소켓 연결됨:', socket.id);

    if (getActivePlayers().length === 0 && players.length > 0) {
        resetRoomCompletely();
    }

    socket.on('joinRoom', (rawId) => {
        if (getActivePlayers().length === 0 && players.length > 0) {
            resetRoomCompletely();
        }

        const userId = (rawId || '').trim();
        if (!userId) {
            return socket.emit('joinError', '사용할 ID를 입력해 주세요!');
        }

        const activeCount = getActivePlayers().length;
        if (activeCount >= roomSettings.maxPlayers) {
            return socket.emit('joinError', `최대 인원(${roomSettings.maxPlayers}명)이 꽉 찼어요!`);
        }

        const existingPlayer = players.find(p => p.userId === userId);
        if (existingPlayer && existingPlayer.active) {
            return socket.emit('joinError', '이미 접속 중인 ID예요! 다른 ID를 입력해 주세요.');
        }

        if (reservedIds.has(userId) && !existingPlayer) {
            return socket.emit('joinError', '이번 판에서 이미 예약된 ID예요! 다른 ID를 입력해 주세요.');
        }

        let isRejoin = false;
        let isHost = false;
        let targetPlayer;

        if (existingPlayer) {
            isRejoin = true;
            existingPlayer.socketId = socket.id;
            existingPlayer.active = true;
            isHost = existingPlayer.isHost;
            targetPlayer = existingPlayer;
        } else {
            isHost = activeCount === 0;
            const eligibleFromPartIndex = isGameRunning
                ? (phase === 'question_write' ? 0 : currentQuestionIndex + 1)
                : 0;

            targetPlayer = {
                socketId: socket.id,
                userId,
                isHost,
                active: true,
                joinedMidGame: isGameRunning,
                eligibleFromPartIndex
            };
            players.push(targetPlayer);

            if (isGameRunning) {
                reservedIds.add(userId);
            }
        }

        const alreadySubmittedQuestion = submittedQuestions.some(q => q.authorId === userId);
        const currentPartVoteMap = votesByPart[currentQuestionIndex];
        const alreadyVotedCurrentPart = Boolean(currentPartVoteMap && currentPartVoteMap.has(userId));

        socket.emit('joinSuccess', {
            userId,
            isHost,
            isRejoin,
            isGameRunning,
            phase,
            settings: roomSettings,
            modeInfo: MODES[roomSettings.mode],
            alreadySubmittedQuestion,
            alreadyVotedCurrentPart
        });

        broadcastLobbyState();

        if (phase === 'answer_vote' && shuffledQuestions[currentQuestionIndex]) {
            const currentQ = shuffledQuestions[currentQuestionIndex];
            const activeIds = getActivePlayers().map(ap => ap.userId);
            getActivePlayers().forEach(p => {
                const partMap = votesByPart[currentQuestionIndex] || new Map();
                const alreadyDone = partMap.has(p.userId);
                const canVote = currentQuestionIndex >= p.eligibleFromPartIndex && !alreadyDone;
                io.to(p.socketId).emit('answerPhaseStarted', {
                    partNumber: currentQuestionIndex + 1,
                    totalParts: shuffledQuestions.length,
                    question: currentQ.text,
                    timeLeft,
                    modeName: MODES[roomSettings.mode].name,
                    activePlayers: activeIds,
                    canVote,
                    alreadyVoted: alreadyDone,
                    waitingNextPart: currentQuestionIndex < p.eligibleFromPartIndex,
                    eligiblePartNumber: p.eligibleFromPartIndex + 1,
                    preserveDraft: true
                });
            });
            io.emit('updateVoteCount', {
                voted: (votesByPart[currentQuestionIndex] || new Map()).size,
                total: getEligibleVotersForCurrentPart().length
            });
        } else if (isGameRunning) {
            if (phase === 'question_write') {
                const writers = getEligibleQuestionWriters();
                socket.emit('roundStarted', {
                    timeLeft,
                    totalPlayers: writers.length,
                    modeName: MODES[roomSettings.mode].name,
                    canWriteQuestion: !targetPlayer.joinedMidGame,
                    alreadySubmitted: alreadySubmittedQuestion
                });
                socket.emit('updateSubmittedCount', {
                    submitted: submittedQuestions.length,
                    total: writers.length
                });
            } else if (phase === 'round_result') {
                const latestResult = finishedParts[finishedParts.length - 1];
                if (latestResult) {
                    socket.emit('roundResultPublished', latestResult);
                }
            }
        } else if (phase === 'game_over') {
            socket.emit('gameEnded', { parts: finishedParts });
        }
    });

    socket.on('transferHost', (targetUserId) => {
        const me = players.find(p => p.socketId === socket.id && p.active);
        if (!me || !me.isHost) return;

        const cleanTargetId = (targetUserId || '').trim();
        const target = players.find(p => p.userId === cleanTargetId && p.active);
        if (!target || target.userId === me.userId) return;

        me.isHost = false;
        target.isHost = true;

        io.emit('hostChanged', {
            newHostId: target.userId,
            reason: 'transfer'
        });
        broadcastLobbyState();
    });

    socket.on('updateSettings', (newSettings) => {
        const me = players.find(p => p.socketId === socket.id && p.active);
        if (!me || !me.isHost) return;

        if (newSettings.mode && MODES[newSettings.mode]) {
            roomSettings.mode = newSettings.mode;
        }
        if (newSettings.maxPlayers !== undefined) {
            const parsed = parseInt(newSettings.maxPlayers, 10);
            if (!isNaN(parsed)) {
                const minAllowed = Math.max(2, getActivePlayers().length);
                roomSettings.maxPlayers = Math.min(99, Math.max(minAllowed, parsed));
            }
        }
        broadcastLobbyState();
    });

    socket.on('startGame', () => {
        const me = players.find(p => p.socketId === socket.id && p.active);
        if (!me || !me.isHost) return;

        const activeCount = getActivePlayers().length;
        if (activeCount < 2) {
            return socket.emit('lobbyAlert', '최소 2명 이상 모여야 게임을 시작할 수 있어요!');
        }

        startQuestionRound();
    });

    socket.on('backToLobby', () => {
        const me = players.find(p => p.socketId === socket.id && p.active);
        if (!me || !me.isHost) return;

        returnToLobbyCleanly();
    });

    socket.on('submitQuestion', (rawQ) => {
        if (phase !== 'question_write') return;
        const me = players.find(p => p.socketId === socket.id && p.active);
        if (!me || me.joinedMidGame) return;

        const qText = (rawQ || '').trim();
        if (!qText) return;

        if (submittedQuestions.some(item => item.authorId === me.userId)) return;

        submittedQuestions.push({
            authorId: me.userId,
            text: qText
        });

        const writers = getEligibleQuestionWriters();
        io.emit('updateSubmittedCount', {
            submitted: submittedQuestions.length,
            total: writers.length
        });

        if (writers.length > 0 && submittedQuestions.length >= writers.length) {
            finishQuestionPhase();
        }
    });

    socket.on('updateVoteDraft', (payload) => {
        if (phase !== 'answer_vote') return;
        const me = players.find(p => p.socketId === socket.id && p.active);
        if (!me || currentQuestionIndex < me.eligibleFromPartIndex) return;

        const partVoteMap = votesByPart[currentQuestionIndex];
        if (partVoteMap && partVoteMap.has(me.userId)) return;

        draftVotes.set(me.userId, {
            targetId: payload && payload.targetId ? String(payload.targetId).trim() : '',
            reason: payload && payload.reason ? String(payload.reason) : ''
        });
    });

    socket.on('submitVote', (payload) => {
        if (phase !== 'answer_vote') return;
        const me = players.find(p => p.socketId === socket.id && p.active);
        if (!me) return;

        if (currentQuestionIndex < me.eligibleFromPartIndex) {
            return socket.emit('voteError', '현재 진행 중인 질문에는 참여할 수 없어요! 다음 질문부터 참여해 주세요.');
        }

        const partVoteMap = votesByPart[currentQuestionIndex];
        if (!partVoteMap || partVoteMap.has(me.userId)) return;

        const targetId = (payload && payload.targetId ? payload.targetId : '').trim();
        const reason = (payload && payload.reason ? payload.reason : '').trim();

        if (!targetId || targetId === me.userId) {
            return socket.emit('voteError', '자기 자신은 선택할 수 없어요! 다른 참가자를 골라 주세요.');
        }

        const targetExists = getActivePlayers().some(p => p.userId === targetId);
        if (!targetExists) {
            return socket.emit('voteError', '선택한 대상이 현재 참여 목록에 없어요.');
        }

        draftVotes.delete(me.userId);
        partVoteMap.set(me.userId, {
            targetId,
            reason: reason || '이유 없음'
        });

        io.emit('updateVoteCount', {
            voted: partVoteMap.size,
            total: getEligibleVotersForCurrentPart().length
        });

        socket.emit('voteAccepted');

        if (partVoteMap.size >= getEligibleVotersForCurrentPart().length) {
            finishAnswerPhase();
        }
    });

    socket.on('nextQuestion', () => {
        const me = players.find(p => p.socketId === socket.id && p.active);
        if (!me || !me.isHost) return;
        if (phase !== 'round_result') return;

        if (currentQuestionIndex + 1 < shuffledQuestions.length) {
            currentQuestionIndex++;
            startAnswerPhase();
        } else {
            endGame();
        }
    });

    socket.on('disconnect', () => {
        const player = players.find(p => p.socketId === socket.id);
        if (!player) return;

        player.active = false;
        draftVotes.delete(player.userId);

        if (!isGameRunning && phase === 'lobby') {
            reservedIds.delete(player.userId);
            players = players.filter(p => p.active);
        }

        if (player.isHost) {
            player.isHost = false;
            const nextHost = getActivePlayers()[0];
            if (nextHost) {
                nextHost.isHost = true;
                io.emit('hostChanged', {
                    newHostId: nextHost.userId,
                    reason: 'disconnect'
                });
            }
        }

        const activeList = getActivePlayers();

        if (activeList.length === 0) {
            resetRoomCompletely();
            return;
        }

        broadcastLobbyState();

        if (phase === 'answer_vote' && shuffledQuestions[currentQuestionIndex]) {
            const currentQ = shuffledQuestions[currentQuestionIndex];
            const activeIds = activeList.map(ap => ap.userId);
            activeList.forEach(p => {
                const partMap = votesByPart[currentQuestionIndex] || new Map();
                const alreadyDone = partMap.has(p.userId);
                const canVote = currentQuestionIndex >= p.eligibleFromPartIndex && !alreadyDone;
                io.to(p.socketId).emit('answerPhaseStarted', {
                    partNumber: currentQuestionIndex + 1,
                    totalParts: shuffledQuestions.length,
                    question: currentQ.text,
                    timeLeft,
                    modeName: MODES[roomSettings.mode].name,
                    activePlayers: activeIds,
                    canVote,
                    alreadyVoted: alreadyDone,
                    waitingNextPart: currentQuestionIndex < p.eligibleFromPartIndex,
                    preserveDraft: true
                });
            });
        }

        if (isGameRunning) {
            if (phase === 'question_write') {
                const writers = getEligibleQuestionWriters();
                io.emit('updateSubmittedCount', {
                    submitted: submittedQuestions.length,
                    total: writers.length
                });
                if (writers.length > 0 && submittedQuestions.length >= writers.length) {
                    finishQuestionPhase();
                }
            } else if (phase === 'answer_vote') {
                const partVoteMap = votesByPart[currentQuestionIndex] || new Map();
                const eligibleCount = getEligibleVotersForCurrentPart().length;
                io.emit('updateVoteCount', {
                    voted: partVoteMap.size,
                    total: eligibleCount
                });
                if (partVoteMap.size >= eligibleCount) {
                    finishAnswerPhase();
                }
            }
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`게임 서버가 포트 ${PORT} 에서 무사히 실행 중입니다!`);
});