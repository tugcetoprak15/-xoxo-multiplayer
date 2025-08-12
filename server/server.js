// server/server.js
const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Statik dosyalar
app.use(express.static(path.join(__dirname, '..', 'public')));

// ---- Oyun Eşleştirme ve Durumlar ----
// 1v1 ve 2v2 için ayrı kuyruklar tutuyoruz: size -> [{ socketId, name, timer, deadline }]
const queues = {
  '1v1': new Map(),
  '2v2': new Map(),
};

const games = new Map(); // roomId -> state
let roomCounter = 1;

// Bekleme limiti (ms)
const WAIT_LIMIT = 3 * 60 * 1000; // 3 dakika

// --- Yardımcılar ---
function makeCombos(n) {
  const c = [];
  // yatay
  for (let r = 0; r < n; r++)
    for (let col = 0; col <= n - 3; col++)
      c.push([r * n + col, r * n + col + 1, r * n + col + 2]);
  // dikey
  for (let col = 0; col < n; col++)
    for (let r = 0; r <= n - 3; r++)
      c.push([r * n + col, (r + 1) * n + col, (r + 2) * n + col]);
  // çapraz \
  for (let r = 0; r <= n - 3; r++)
    for (let col = 0; col <= n - 3; col++)
      c.push([r * n + col, (r + 1) * n + col + 1, (r + 2) * n + col + 2]);
  // çapraz /
  for (let r = 0; r <= n - 3; r++)
    for (let col = 2; col < n; col++)
      c.push([r * n + col, (r + 1) * n + col - 1, (r + 2) * n + col - 2]);
  return c;
}

function getSocket(id) {
  return id ? io.sockets.sockets.get(id) : null;
}
function safeEmitTo(id, event, payload) {
  const s = getSocket(id);
  if (s) s.emit(event, payload);
}

function ensureQueue(mode, size) {
  if (!queues[mode].has(size)) queues[mode].set(size, []);
  return queues[mode].get(size);
}

function removeFromQueue(mode, size, socketId) {
  const q = queues[mode].get(size);
  if (!q) return;
  const idx = q.findIndex(x => x.socketId === socketId);
  if (idx !== -1) {
    const p = q[idx];
    if (p.timer) clearTimeout(p.timer);
    q.splice(idx, 1);
  }
  if (q.length === 0) queues[mode].delete(size);
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function symbolOf(g, socketId) {
  if (!g) return null;
  if (g.mode === '1v1') {
    if (g.players.X === socketId) return 'X';
    if (g.players.O === socketId) return 'O';
    return null;
  }
  // 2v2
  if (g.teams.X.includes(socketId)) return 'X';
  if (g.teams.O.includes(socketId)) return 'O';
  return null;
}

// --- Oda oluşturucular ---
function createRoom1v1(p1, p2, size) {
  const roomId = `xox-${size}-${roomCounter++}`;
  const pX = p1.socketId;
  const pO = p2.socketId;

  getSocket(pX)?.join(roomId);
  getSocket(pO)?.join(roomId);

  const state = {
    mode: '1v1',
    roomId,
    size,
    board: Array(size * size).fill(null),
    turn: 'X',
    players: { X: pX, O: pO },
    names: {
      X: getSocket(pX)?.data.name || p1.name || 'Oyuncu 1',
      O: getSocket(pO)?.data.name || p2.name || 'Oyuncu 2',
    },
    combos: makeCombos(size),
    history: [],
    canUndo: { X: true, O: true },
  };
  games.set(roomId, state);

  safeEmitTo(pX, 'start', {
    roomId, size, mode: '1v1', yourSymbol: 'X',
    names: state.names, turn: state.turn, canUndo: state.canUndo
  });
  safeEmitTo(pO, 'start', {
    roomId, size, mode: '1v1', yourSymbol: 'O',
    names: state.names, turn: state.turn, canUndo: state.canUndo
  });
}

function createRoom2v2(group, size) {
  // group: [{socketId, name}, ... 4 kişi]
  const roomId = `xox-${size}-${roomCounter++}`;

  // Rastgele karıştır, ilk 2 -> X takımı, diğer 2 -> O takımı
  shuffle(group);
  const teamX = [group[0].socketId, group[1].socketId];
  const teamO = [group[2].socketId, group[3].socketId];

  for (const p of group) getSocket(p.socketId)?.join(roomId);

  const namesById = {};
  for (const p of group) {
    namesById[p.socketId] = getSocket(p.socketId)?.data.name || p.name || 'Oyuncu';
  }

  const state = {
    mode: '2v2',
    roomId,
    size,
    board: Array(size * size).fill(null),
    turn: 'X',
    teams: { X: teamX, O: teamO },           // her takım 2 oyuncu
    namesById,                                // id -> ad
    combos: makeCombos(size),
    history: [],
    canUndo: { X: true, O: true },            // takım başına 1 hak
  };
  games.set(roomId, state);

  // Her oyuncuya kendi sembolünü söyle
  for (const sid of teamX) {
    safeEmitTo(sid, 'start', {
      roomId, size, mode: '2v2', yourSymbol: 'X',
      teams: { X: teamX, O: teamO },
      namesById, turn: state.turn, canUndo: state.canUndo
    });
  }
  for (const sid of teamO) {
    safeEmitTo(sid, 'start', {
      roomId, size, mode: '2v2', yourSymbol: 'O',
      teams: { X: teamX, O: teamO },
      namesById, turn: state.turn, canUndo: state.canUndo
    });
  }
}

io.on('connection', (socket) => {
  // Kuyruğa katıl
  // payload: { name, size, mode }  -> mode: '1v1' (varsayılan) veya '2v2'
  socket.on('join', ({ name, size, mode = '1v1' }) => {
    size = parseInt(size, 10);
    socket.data.name = name;
    socket.data.size = size;
    socket.data.mode = mode;

    if (!['1v1', '2v2'].includes(mode)) mode = '1v1';

    const q = ensureQueue(mode, size);

    // Zaten bu soket kuyrukta mı?
    if (q.some(p => p.socketId === socket.id)) {
      // Kalan süreyi bul (ilk eşleşen kaydı baz al)
      const self = q.find(p => p.socketId === socket.id);
      const left = Math.max(0, (self?.deadline ?? Date.now()) - Date.now());
      socket.emit('waiting', { roomId: null, leftMs: left, mode });
      return;
    }

    // Kuyruğa ekle + timeout kur
    const deadline = Date.now() + WAIT_LIMIT;
    const timer = setTimeout(() => {
      // hâlâ kuyruktaysa çıkar ve haber ver
      removeFromQueue(mode, size, socket.id);
      safeEmitTo(socket.id, 'waitTimeout', { mode, size });
    }, WAIT_LIMIT);

    q.push({ socketId: socket.id, name, timer, deadline });
    socket.emit('waiting', { roomId: null, leftMs: WAIT_LIMIT, mode });

    // Eşleştirme koşulları
    if (mode === '1v1' && q.length >= 2) {
      // İlk iki kişiyi al
      const p1 = q.shift();
      const p2 = q.shift();
      if (p1.timer) clearTimeout(p1.timer);
      if (p2.timer) clearTimeout(p2.timer);
      createRoom1v1(p1, p2, size);
    }

    if (mode === '2v2' && q.length >= 4) {
      const group = [q.shift(), q.shift(), q.shift(), q.shift()];
      for (const p of group) if (p.timer) clearTimeout(p.timer);
      createRoom2v2(group, size);
    }
  });

  // Kuyruktan ayrıl
  socket.on('leaveQueue', ({ size, mode = '1v1' }) => {
    size = parseInt(size, 10);
    removeFromQueue(mode, size, socket.id);
    socket.emit('queueLeft', { size, mode });
  });

  // Hamle
  socket.on('makeMove', ({ roomId, index }) => {
    const g = games.get(roomId); if (!g) return;

    const sym = symbolOf(g, socket.id);
    if (!sym) { safeEmitTo(socket.id, 'invalid', 'Bu oyuna dahil değilsin.'); return; }

    if (g.turn !== sym) { safeEmitTo(socket.id, 'invalid', 'Sıra sende değil.'); return; }
    if (g.board[index] !== null) { safeEmitTo(socket.id, 'invalid', 'Bu kutu dolu.'); return; }

    g.board[index] = sym;
    g.history.push({ index, symbol: sym });

    const won = g.combos.some(combo => combo.every(i => g.board[i] === sym));
    const full = g.board.every(v => v !== null);

    io.to(roomId).emit('move', {
      board: g.board,
      turn: (won || full) ? null : (g.turn === 'X' ? 'O' : 'X'),
    });

    if (won) {
      // Kazanan takımı / oyuncuyu bildir
      if (g.mode === '1v1') {
        io.to(roomId).emit('gameOver', { winner: sym, names: g.names, mode: '1v1' });
      } else {
        io.to(roomId).emit('gameOver', { winner: sym, mode: '2v2' });
      }
      games.delete(roomId);
      return;
    }
    if (full) {
      io.to(roomId).emit('gameOver', { winner: null, mode: g.mode });
      games.delete(roomId);
      return;
    }
    g.turn = g.turn === 'X' ? 'O' : 'X';
  });

  // Geri al (1v1: oyuncu başı 1 hak, 2v2: takım başı 1 hak)
  socket.on('undoMove', ({ roomId }) => {
    const g = games.get(roomId); if (!g) return;
    const sym = symbolOf(g, socket.id);
    if (!sym) { safeEmitTo(socket.id, 'invalid', 'Bu oyuna dahil değilsin.'); return; }

    if (!g.canUndo[sym]) { safeEmitTo(socket.id, 'invalid', 'Geri alma hakkınız bitti.'); return; }
    if (g.history.length === 0) { safeEmitTo(socket.id, 'invalid', 'Geri alınacak hamle yok.'); return; }

    const last = g.history[g.history.length - 1];
    if (last.symbol !== sym) {
      safeEmitTo(socket.id, 'invalid', 'Sadece kendi takımının son hamlesini geri alabilirsiniz.');
      return;
    }

    g.history.pop();
    g.board[last.index] = null;
    g.canUndo[sym] = false;
    g.turn = sym;

    io.to(roomId).emit('undo', { board: g.board, turn: g.turn, canUndo: g.canUndo, who: sym });
  });

  // ---- Chat ----
  // payload: { roomId, scope: 'all' | 'team', text }
  socket.on('chat:send', ({ roomId, scope = 'all', text }) => {
    const g = games.get(roomId); if (!g) return;
    const sym = symbolOf(g, socket.id); if (!sym) return;

    const clean = (text || '').toString().slice(0, 500).trim();
    if (!clean) return;

    const from = {
      id: socket.id,
      name: socket.data?.name || 'Oyuncu',
      symbol: sym,
    };

    const payload = { from, scope, text: clean, ts: Date.now() };

    if (scope === 'team' && g.mode === '2v2') {
      for (const sid of g.teams[sym]) safeEmitTo(sid, 'chat:message', payload);
    } else {
      io.to(roomId).emit('chat:message', payload);
    }
  });

  // Bağlantı koptuğunda
  socket.on('disconnect', () => {
    // Kuyruklardan temizle
    for (const mode of Object.keys(queues)) {
      for (const [size, q] of queues[mode]) {
        const idx = q.findIndex(p => p.socketId === socket.id);
        if (idx !== -1) {
          const p = q[idx];
          if (p.timer) clearTimeout(p.timer);
          q.splice(idx, 1);
        }
        if (q.length === 0) queues[mode].delete(size);
      }
    }

    // Oyun içindeyse rakiplere haber ver ve oyunu bitir
    for (const [roomId, g] of games) {
      const in1v1 = g.mode === '1v1' && (g.players.X === socket.id || g.players.O === socket.id);
      const in2v2 = g.mode === '2v2' && (g.teams.X.includes(socket.id) || g.teams.O.includes(socket.id));
      if (in1v1 || in2v2) {
        io.to(roomId).emit('playerLeft', { who: socket.id });
        games.delete(roomId);
        break;
      }
    }
  });
});

// ---- SUNUCUYU BAŞLAT ----
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server ready on http://127.0.0.1:${PORT}`);
});
