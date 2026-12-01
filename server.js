const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});

const PORT = process.env.PORT || 3000;

// 정적 파일 제공
app.use(express.static(__dirname));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// 사진 판독 AI (고전 문헌 판별 + 판독) - Netlify 없이 로컬 서버로 쓸 때용
// 사용: ANTHROPIC_API_KEY 환경변수 설정 후 npm start
const { analyze, statusOf } = require('./ai-analyze');
app.set('trust proxy', 1);   // Render 등 프록시 뒤에서 실제 접속자 IP를 읽기 위함
app.post('/api/analyze', express.json({ limit: '8mb' }), async (req, res) => {
    try {
        res.json(await analyze(req.body, req.ip));
    } catch (e) {
        console.error('[analyze]', e.code || e.message);
        res.status(statusOf(e)).json({ error: e.code || 'server_error' });
    }
});

// 활성 방 목록 관리
// roomId -> { id, hostId, status: 'waiting'|'playing'|'finished', players: [...], questions: [...] }
const rooms = new Map();

function generateRoomCode() {
    let code;
    let tries = 0;
    do {
        code = Math.floor(1000 + Math.random() * 9000).toString();
        tries++;
    } while (rooms.has(code) && tries < 100);
    return code;
}

function getSanitizedPlayers(players) {
    return players.map((p, idx) => ({
        id: p.id,
        name: p.name,
        isHost: p.isHost,
        score: p.score,
        correct: p.correct || 0,
        finished: p.finished
    }));
}

io.on('connection', (socket) => {
    console.log(`[Socket Connected] ID: ${socket.id}`);

    // 1. 방 개설
    socket.on('create_room', (data) => {
        const playerName = (data && data.playerName && data.playerName.trim()) || '선비';
        const roomId = generateRoomCode();

        const room = {
            id: roomId,
            hostId: socket.id,
            status: 'waiting',
            players: [
                {
                    id: socket.id,
                    name: playerName,
                    isHost: true,
                    score: 0,
                    correct: 0,
                    finished: false
                }
            ],
            questions: []
        };

        rooms.set(roomId, room);
        socket.join(roomId);

        console.log(`[Room Created] Code: ${roomId}, Host: ${playerName} (${socket.id})`);

        socket.emit('room_created', {
            roomId: roomId,
            isHost: true,
            players: getSanitizedPlayers(room.players)
        });
    });

    // 2. 초대 코드로 방 입장
    socket.on('join_room', (data) => {
        const roomId = data && data.roomId ? String(data.roomId).trim() : '';
        const playerName = (data && data.playerName && data.playerName.trim()) || '학우';

        if (!rooms.has(roomId)) {
            socket.emit('join_error', '존재하지 않는 방 코드입니다. 코드를 다시 확인해 주세요.');
            return;
        }

        const room = rooms.get(roomId);

        if (room.status === 'playing') {
            socket.emit('join_error', '이미 퀴즈 대결이 진행 중인 방입니다.');
            return;
        }

        if (room.players.length >= 8) {
            socket.emit('join_error', '해당 방은 정원(최대 8명)이 찼습니다.');
            return;
        }

        // 중복 입장 방지
        const existing = room.players.find(p => p.id === socket.id);
        if (!existing) {
            room.players.push({
                id: socket.id,
                name: playerName,
                isHost: false,
                score: 0,
                correct: 0,
                finished: false
            });
        }

        socket.join(roomId);
        console.log(`[Player Joined] Room: ${roomId}, Player: ${playerName} (${socket.id})`);

        socket.emit('room_joined', {
            roomId: roomId,
            isHost: room.hostId === socket.id,
            players: getSanitizedPlayers(room.players)
        });

        // 방 전체에 참가자 목록 갱신 통보
        io.to(roomId).emit('update_room_players', {
            players: getSanitizedPlayers(room.players)
        });
    });

    // 3. 방 나가기
    socket.on('leave_room', (data) => {
        const roomId = data && data.roomId ? String(data.roomId).trim() : null;
        handleLeaveRoom(socket, roomId);
    });

    // 4. 퀴즈 대결 시작 (방장만 가능)
    socket.on('start_quiz', (data) => {
        const roomId = data && data.roomId ? String(data.roomId).trim() : null;
        if (!roomId || !rooms.has(roomId)) return;

        const room = rooms.get(roomId);
        if (room.hostId !== socket.id) {
            socket.emit('toast_message', '방장만 퀴즈를 시작할 수 있습니다.');
            return;
        }

        room.status = 'playing';
        room.questions = data.questions || [];
        // 플레이어 상태 리셋
        room.players.forEach(p => {
            p.score = 0;
            p.correct = 0;
            p.finished = false;
        });

        console.log(`[Quiz Started] Room: ${roomId}, Total Questions: ${room.questions.length}`);

        // 모든 방 참가자에게 퀴즈 시작 알림 (동일 문제 세트 전달)
        io.to(roomId).emit('quiz_started', {
            questions: room.questions
        });
    });

    // 5. 실시간 점수 업데이트 (문제 풀 때마다 전송)
    socket.on('submit_score', (data) => {
        const roomId = data && data.roomId ? String(data.roomId).trim() : null;
        if (!roomId || !rooms.has(roomId)) return;

        const room = rooms.get(roomId);
        const player = room.players.find(p => p.id === socket.id);
        if (player) {
            player.score = data.score || 0;
            player.correct = data.correct || 0;
        }

        io.to(roomId).emit('score_updated', {
            players: getSanitizedPlayers(room.players)
        });
    });

    // 6. 퀴즈 완주 (모든 문제 종료 시)
    socket.on('player_finished', (data) => {
        const roomId = data && data.roomId ? String(data.roomId).trim() : null;
        if (!roomId || !rooms.has(roomId)) return;

        const room = rooms.get(roomId);
        const player = room.players.find(p => p.id === socket.id);
        if (player) {
            player.score = data.finalScore || 0;
            player.correct = data.correctCount || 0;
            player.finished = true;
        }

        // 순위 계산
        const sorted = [...room.players].sort((a, b) => b.score - a.score);
        const rankings = sorted.map((p, idx) => ({
            rank: idx + 1,
            id: p.id,
            name: p.name,
            score: p.score,
            correct: p.correct || 0,
            isHost: p.isHost
        }));

        // 전원 완주 여부 확인
        const allFinished = room.players.every(p => p.finished);
        if (allFinished) {
            room.status = 'finished';
            console.log(`[Quiz All Finished] Room: ${roomId}`);
            io.to(roomId).emit('quiz_game_over', {
                rankings: rankings,
                allFinished: true
            });
        } else {
            // 본인에게는 즉시 순위 전달
            socket.emit('quiz_game_over', {
                rankings: rankings,
                allFinished: false
            });
        }
    });

    // 연결 종료 시 처리
    socket.on('disconnect', () => {
        console.log(`[Socket Disconnected] ID: ${socket.id}`);
        // 참가하고 있던 방 정리
        rooms.forEach((room, roomId) => {
            const idx = room.players.findIndex(p => p.id === socket.id);
            if (idx !== -1) {
                handleLeaveRoom(socket, roomId);
            }
        });
    });
});

function handleLeaveRoom(socket, roomId) {
    if (!roomId || !rooms.has(roomId)) {
        rooms.forEach((room, rId) => {
            const idx = room.players.findIndex(p => p.id === socket.id);
            if (idx !== -1) {
                handleLeaveRoom(socket, rId);
            }
        });
        return;
    }

    const room = rooms.get(roomId);
    const wasHost = room.hostId === socket.id;
    room.players = room.players.filter(p => p.id !== socket.id);
    socket.leave(roomId);

    if (room.players.length === 0) {
        rooms.delete(roomId);
        console.log(`[Room Deleted] Room: ${roomId}`);
    } else {
        if (wasHost) {
            // 다음 참가자에게 방장 위임
            room.hostId = room.players[0].id;
            room.players[0].isHost = true;
            io.to(roomId).emit('host_changed', {
                newHostId: room.hostId,
                newHostName: room.players[0].name
            });
        }
        io.to(roomId).emit('update_room_players', {
            players: getSanitizedPlayers(room.players)
        });
    }
}

server.listen(PORT, '0.0.0.0', () => {
    console.log(`===============================================`);
    console.log(` 애국어 실시간 사자성어 퀴즈 대결 서버 구동 완료`);
    console.log(` 접속 주소: http://localhost:${PORT}`);

    // 같은 와이파이의 휴대폰·다른 컴퓨터가 접속할 주소 안내
    const nets = require('os').networkInterfaces();
    Object.keys(nets).forEach((name) => {
        (nets[name] || []).forEach((n) => {
            if (n.family === 'IPv4' && !n.internal) {
                console.log(` 휴대폰 접속 주소 (같은 와이파이): http://${n.address}:${PORT}`);
            }
        });
    });
    console.log(` ※ 휴대폰 카메라 실시간 촬영은 https 주소에서만 켜져요 (실행방법.txt 참고)`);
    console.log(`===============================================`);
});
