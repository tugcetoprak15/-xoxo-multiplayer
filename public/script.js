/* -----------------------
   Particles arkaplanı
------------------------*/
particlesJS('particles-js', {
  particles: {
    number: { value: 180, density: { enable: true, value_area: 800 } },
    color: { value: '#ffffff' },
    shape: { type: 'circle' },
    opacity: { value: 0.9 },
    size: { value: 4, random: true },
    line_linked: { enable: true, distance: 150, color: '#ffffff', opacity: 0.8, width: 2 },
    move: { enable: true, speed: 4 }
  },
  interactivity: {
    detect_on: 'canvas',
    events: { onhover: { enable: true, mode: 'repulse' }, onclick: { enable: true, mode: 'push' }, resize: true },
    modes: { repulse: { distance: 200, duration: 0.4 }, push: { particles_nb: 4 } }
  },
  retina_detect: true
});

/* -----------------------
   Multiplayer XOX (Socket.IO)
   - 1v1 & 2v2 (rastgele takım)
   - 1 kez Undo (oyuncu/ takım başı)
   - Chat: Genel / Takım
------------------------*/
document.addEventListener('DOMContentLoaded', () => {
  // ---- DOM referansları ----
  const startBtn       = document.getElementById('startGame');
  const loginContainer = document.getElementById('loginContainer');
  const gameContainer  = document.getElementById('gameContainer');
  const tryBtn         = document.getElementById('try-btn');
  const undoBtn        = document.getElementById('undo-btn');
  const turnDisplay    = document.getElementById('turnDisplay');
  const winnerNameEl   = document.getElementById('winnerName');
  const modeSel        = document.getElementById('mode');

  // Chat (iki tasarıma da uyumlu)
  const chatContainer  = document.getElementById('chatContainer');  // inline
  const chatToggleBtn  = document.querySelector('.chat-toggle');     // offcanvas butonu
  const chatPanelEl    = document.getElementById('chatPanel');       // offcanvas panel

  // Ortak chat alanları
  const chatScopeSel   = document.getElementById('chatScope'); // 'all' | 'team'
  const chatForm       = document.getElementById('chatForm');
  const chatInput      = document.getElementById('chatInput');
  const chatLog        = document.getElementById('chatLog');
  const teamLabel      = document.getElementById('teamLabel');
  
  // ---- Socket ----
  const socket = io();

  // ---- Ses (autoplay kilidi için hazırlık) ----
  const winSound = document.getElementById('winSound');
  if (winSound) winSound.volume = 0.7;

  let audioUnlocked = false;
  function unlockAudioOnce() {
    if (audioUnlocked || !winSound) return;
    audioUnlocked = true;
    winSound.play().then(() => {
      winSound.pause();
      winSound.currentTime = 0;
    }).catch(() => {});
  }
  ['click','touchstart','keydown'].forEach(ev =>
    window.addEventListener(ev, unlockAudioOnce, { once: true, passive: true })
  );

  // ---- Oyun durumu ----
  let roomId     = null;
  let mySymbol   = null;       // 'X' | 'O'
  let size       = 3;
  let mode       = '1v1';      // '1v1' | '2v2'
  let names      = { X: 'Oyuncu 1', O: 'Oyuncu 2' }; // turn göstergesi için
  let namesById  = null;       // 2v2: id -> name
  let teams      = null;       // 2v2: { X:[sid,sid], O:[sid,sid] }
  let board      = [];
  let isMyTurn   = false;
  let canUndo    = { X: true, O: true };

  // ---- Bekleme sayacı ----
  let waitInterval = null;
  let waitDeadline = 0;

  function startWaitCountdown(ms = 180000) {
    stopWaitCountdown();
    waitDeadline = Date.now() + ms;
    const label = loginContainer?.querySelector('h4');
    function tick() {
      const left = Math.max(0, waitDeadline - Date.now());
      const s = Math.ceil(left / 1000);
      if (label) label.innerText = `Eşleşme bekleniyor… (${s}s)`;
      if (left <= 0) stopWaitCountdown();
    }
    tick();
    waitInterval = setInterval(tick, 1000);
  }
  function stopWaitCountdown() {
    if (waitInterval) { clearInterval(waitInterval); waitInterval = null; }
  }

  // ---- UI yardımcıları ----
  function hideChatUI() {
    chatContainer?.classList.add('d-none');      // inline
    chatToggleBtn?.classList.add('d-none');      // offcanvas buton
    if (chatPanelEl) bootstrap.Offcanvas.getOrCreateInstance(chatPanelEl).hide();
  }
  function showChatUI() {
    chatContainer?.classList.remove('d-none');
    chatToggleBtn?.classList.remove('d-none');
  }

  function setLobby() {
    gameContainer?.classList.add('d-none');
    tryBtn?.classList.add('d-none');
    undoBtn?.classList.add('d-none');
    loginContainer?.classList.remove('d-none');

    if (turnDisplay) turnDisplay.textContent = '';
    if (winnerNameEl) winnerNameEl.textContent = '';
    if (gameContainer) gameContainer.innerHTML = '';

    // Chat gizle + temizle
    hideChatUI();
    if (chatLog) chatLog.innerHTML = '';
    if (teamLabel) { teamLabel.classList.add('d-none'); teamLabel.textContent = ''; }
    if (chatScopeSel) chatScopeSel.disabled = false;
  }

  function setPlaying() {
    gameContainer?.classList.remove('d-none');
    tryBtn?.classList.remove('d-none');
    undoBtn?.classList.remove('d-none');
    loginContainer?.classList.add('d-none');

    // Chat göster
    showChatUI();

    // 1v1’de takım chatini kilitle
    if (chatScopeSel) chatScopeSel.disabled = (mode === '1v1');
  }

  function renderBoard() {
    if (!gameContainer) return;
    gameContainer.innerHTML = '';

    const cellSize = 60;
    const boardEl = document.createElement('div');
    boardEl.style.display = 'grid';
    boardEl.style.gridTemplateColumns = `repeat(${size}, ${cellSize}px)`;
    boardEl.style.gridTemplateRows    = `repeat(${size}, ${cellSize}px)`;
    boardEl.style.gap = '5px';

    for (let i = 0; i < size * size; i++) {
      const cell = document.createElement('div');
      cell.style.cssText = `width:${cellSize}px;height:${cellSize}px;background:#fff;border:2px solid #ccc;display:flex;align-items:center;justify-content:center;font-size:28px;cursor:pointer;user-select:none`;
      cell.textContent = board[i] || '';
      cell.dataset.index = i;

      cell.addEventListener('click', () => {
        if (!isMyTurn) return;
        if (board[i] !== null) {
          const m = bootstrap.Modal.getOrCreateInstance(document.getElementById('errorModal'));
          const body = document.querySelector('#errorModal .modal-body');
          if (body) body.textContent = '⚠️ Bu kutu dolu!';
          m.show();
          return;
        }
        socket.emit('makeMove', { roomId, index: i });
      });

      boardEl.appendChild(cell);
    }

    gameContainer.appendChild(boardEl);
  }

  function updateTurn(nextTurn) {
    if (nextTurn === null) {
      isMyTurn = false;
      if (undoBtn) undoBtn.disabled = true;
      return;
    }
    const labelX = names?.X || 'X Takımı';
    const labelO = names?.O || 'O Takımı';
    const who = nextTurn === 'X' ? labelX : labelO;

    if (turnDisplay) turnDisplay.textContent = `Sıra → ${who}`;
    isMyTurn = (nextTurn === mySymbol);

    // Undo: kendi/ takımının son hamlesi sonrası sıra rakipteyken ve hakkın varsa
    const myCanUndo = canUndo[mySymbol];
    if (undoBtn) undoBtn.disabled = !( !isMyTurn && myCanUndo );
  }

  // ---- Başlat ----
  startBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    const nameInput = document.getElementById('player1');
    const sizeSel   = document.getElementById('boardSize');
    const p1 = (nameInput?.value || '').trim();
    size = parseInt(sizeSel?.value || '3', 10);
    mode = modeSel?.value || '1v1';

    // hata mesajı
    const errEl = document.getElementById('errorMsg');
    if (!p1) {
      if (errEl) errEl.style.display = 'block';
      return;
    }
    if (errEl) errEl.style.display = 'none';

    socket.emit('join', { name: p1, size, mode });
    bootstrap.Modal.getInstance(document.getElementById('gameModal'))?.hide();
    const waitingLabel = loginContainer?.querySelector('h4');
    if (waitingLabel) waitingLabel.innerText = 'Eşleşme bekleniyor...';
  });

  // Tekrar oyna (global)
  window.tryGame = function tryGame() {
    stopWaitCountdown();
    setLobby();
    const title = loginContainer?.querySelector('h4');
    if (title) title.innerText = '✗♡✗ Oyunu';
    bootstrap.Modal.getOrCreateInstance(document.getElementById('dsds')).hide();
    socket.disconnect(); setTimeout(() => socket.connect(), 150);
  };

  // Geri al (global)
  window.undoMyMove = function undoMyMove() {
    if (!undoBtn || undoBtn.disabled) return;
    socket.emit('undoMove', { roomId });
  };

  /* ======================
     CHAT KISMI
     - Enter: gönder
     - Shift+Enter: yeni satır
     - Çift boşluk (400ms): gönder
  ====================== */
  if (chatInput && chatForm) {
    // Enter -> gönder, Shift+Enter -> satır başı
    chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        chatForm.requestSubmit();
      }
    });

    // Çift boşluk (double-space) ile gönder
    let lastSpaceAt = 0;
    chatInput.addEventListener('keydown', (e) => {
      if (e.key === ' ' && !e.ctrlKey && !e.altKey) {
        const now = Date.now();
        const caretAtEnd = chatInput.selectionStart === chatInput.value.length;

        if (
          caretAtEnd &&
          now - lastSpaceAt < 400 &&
          chatInput.value.trim().length > 0
        ) {
          e.preventDefault(); // ikinci boşluğu yazdırma
          chatForm.requestSubmit();
        } else {
          lastSpaceAt = now;
        }
      }
    });
  }

  // Form gönderimi
  chatForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!roomId) return;

    const text = (chatInput?.value || '').trim();
    if (!text) return;

    const scope = (chatScopeSel?.value === 'team' && mode === '2v2') ? 'team' : 'all';
    socket.emit('chat:send', { roomId, scope, text });
    chatInput.value = '';
  });

  // ---- Socket olayları ----
  socket.on('waiting', (info = {}) => {
    console.log('Eşleşme bekleniyor…');
    startWaitCountdown(info.leftMs ?? 180000);
  });

  socket.on('start', (p) => {
    stopWaitCountdown();

    roomId    = p.roomId;
    size      = p.size;
    mySymbol  = p.yourSymbol;
    board     = Array(size * size).fill(null);
    canUndo   = p.canUndo || { X: true, O: true };
    mode      = p.mode || mode;

    if (mode === '1v1') {
      names     = p.names || { X: 'Oyuncu 1', O: 'Oyuncu 2' };
      namesById = null;
      teams     = null;
      if (teamLabel) { teamLabel.classList.add('d-none'); teamLabel.textContent = ''; }
    } else {
      // 2v2
      namesById = p.namesById || {};
      teams     = p.teams || { X: [], O: [] };
      if (teamLabel) {
        const mates = (teams[mySymbol] || []).map(id => namesById[id] || 'Oyuncu');
        teamLabel.textContent = `${mySymbol} Takımı: ${mates.join(' & ')}`;
        teamLabel.classList.remove('d-none');
      }
      names = {
        X: (teams.X || []).map(id => namesById[id] || 'Oyuncu').join(' & '),
        O: (teams.O || []).map(id => namesById[id] || 'Oyuncu').join(' & ')
      };
    }

    setPlaying();
    renderBoard();
    updateTurn(p.turn);
  });

  socket.on('move', ({ board: newBoard, turn }) => {
    board = newBoard.slice();
    renderBoard();
    updateTurn(turn);
  });

  socket.on('undo', ({ board: newBoard, turn, canUndo: cu, who }) => {
    board = newBoard.slice();
    canUndo = cu || canUndo;
    renderBoard();
    updateTurn(turn);
    if (turnDisplay) turnDisplay.textContent += `  •  (${who} hamlesini geri aldı)`;
  });

  socket.on('invalid', (msg) => {
    const m = bootstrap.Modal.getOrCreateInstance(document.getElementById('errorModal'));
    const body = document.querySelector('#errorModal .modal-body');
    if (body) body.textContent = `⚠️ ${msg}`;
    m.show();
  });

  socket.on('gameOver', ({ winner, names: nm, mode: overMode }) => {
    const m = bootstrap.Modal.getOrCreateInstance(document.getElementById('dsds'));
    if (winner === null) {
      if (winnerNameEl) winnerNameEl.textContent = 'Berabere';
    } else if ((overMode || mode) === '1v1') {
      if (winnerNameEl) winnerNameEl.textContent = winner === 'X' ? (nm?.X || 'X') : (nm?.O || 'O');
    } else {
      const wTeam = (teams?.[winner] || []).map(id => namesById?.[id] || 'Oyuncu');
      if (winnerNameEl) winnerNameEl.textContent = `${winner} Takımı: ${wTeam.join(' & ')}`;
    }

    m.show();
    isMyTurn = false;
    updateTurn(null);
    if (undoBtn) undoBtn.disabled = true;

    // Modal tamamen açıldığında ses + konfeti
    document.getElementById('dsds').addEventListener('shown.bs.modal', () => {
      if (winner !== null) {
        // Ses
        if (winSound) {
          winSound.currentTime = 0;
          winSound.play().catch(()=>{});
        }
        // Konfeti (yüksek z-index ile)
        if (typeof confetti === 'function') {
          const myCanvas = document.createElement('canvas');
          myCanvas.style.cssText = `
            position: fixed;
            inset: 0;
            width: 100%;
            height: 100%;
            pointer-events: none;
            z-index: 9999;
          `;
          document.body.appendChild(myCanvas);

          const shoot = confetti.create(myCanvas, { resize: true, useWorker: true });
          shoot({ particleCount: 180, spread: 75, origin: { y: 0.6 } });
          setTimeout(() => myCanvas.remove(), 3000);
        }
      }
    }, { once: true });
  });

  // Ayrılma / zaman aşımı
  socket.on('opponentLeft', () => {
    alert('Rakibin ayrıldı. Lobiye dönüyorsun.');
    tryGame();
  });
  socket.on('playerLeft', () => {
    alert('Bir oyuncu ayrıldı. Oyun sonlandırıldı, lobiye dönülüyor.');
    tryGame();
  });
  socket.on('waitTimeout', () => {
    stopWaitCountdown();
    alert('3 dakika içinde rakip gelmedi. Lobiye dönülüyor.');
    tryGame();
  });

  // ---- Chat mesajı al + emojify ----
  function emojify(text) {
    return text
      .replace(/:\)/g, '😊')
      .replace(/:\(/g, '😞')
      .replace(/:D/gi, '😄')
      .replace(/<3/g, '❤️')
      .replace(/aaaa/g , '❤️‍🔥🦋😊🥹'); // örnek: özel kısayol
  }

  socket.on('chat:message', ({ from, scope, text, ts }) => {
    if (!chatLog) return;
    const time   = new Date(ts || Date.now()).toLocaleTimeString();
    const scopeTag = scope === 'team' ? '[Takım]' : '[Genel]';
    const symTag   = from?.symbol ? `(${from.symbol})` : '';
    const name     = from?.name || 'Oyuncu';

    const msgWithEmoji = emojify(text);

    const line = document.createElement('div');
    line.innerHTML = `<small>${scopeTag} ${time} ${symTag} <b>${name}</b>:</small> ${msgWithEmoji}`;
    chatLog.appendChild(line);
    chatLog.scrollTop = chatLog.scrollHeight;
  });
});
