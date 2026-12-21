// Servidor do Blocade: fila de pareamento, jogadas validadas e rating (salvo em ratings.json).
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 3000, DB = path.join(__dirname, 'ratings.json');
const D4 = [[0,1],[0,-1],[1,0],[-1,0]];
let rt = {}; try { rt = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch (e) {}
const save = () => fs.writeFile(DB, JSON.stringify(rt), () => {});
const rate = id => rt[id] || 1200;

/* ---- regras (iguais às do cliente) ---- */
const g8 = () => Array.from({length:8}, () => Array(8).fill(0));
const inB = (c,r) => c>=0 && r>=0 && c<=8 && r<=8;
const H = (S,r,c) => r>=0 && r<8 && c>=0 && c<8 && S.hW[r][c];
const V = (S,r,c) => r>=0 && r<8 && c>=0 && c<8 && S.vW[r][c];
function bl(S,c,r,dc,dr){
  if (dr===1) return H(S,r,c)||H(S,r,c-1);
  if (dr===-1) return H(S,r-1,c)||H(S,r-1,c-1);
  if (dc===1) return V(S,r,c)||V(S,r-1,c);
  return V(S,r,c-1)||V(S,r-1,c-1);
}
function dist(S,c,r,g){
  const seen = new Uint8Array(81), q = [[c,r,0]]; seen[r*9+c] = 1;
  for (let i=0;i<q.length;i++){
    const [x,y,d] = q[i]; if (y===g) return d;
    for (const [dc,dr] of D4){
      const nx=x+dc, ny=y+dr;
      if (!inB(nx,ny)||seen[ny*9+nx]||bl(S,x,y,dc,dr)) continue;
      seen[ny*9+nx]=1; q.push([nx,ny,d+1]);
    }
  }
  return Infinity;
}
const dOf = (S,i) => dist(S,S.p[i].c,S.p[i].r,S.p[i].g);
function moves(S,i){
  const p=S.p[i], o=S.p[1-i], res=[];
  for (const [dc,dr] of D4){
    if (bl(S,p.c,p.r,dc,dr)) continue;
    const nc=p.c+dc, nr=p.r+dr; if (!inB(nc,nr)) continue;
    if (nc===o.c && nr===o.r){
      const jc=nc+dc, jr=nr+dr;
      if (inB(jc,jr) && !bl(S,nc,nr,dc,dr)) res.push({c:jc,r:jr});
      else for (const [pc,pr] of (dc?[[0,1],[0,-1]]:[[1,0],[-1,0]])){
        const xc=nc+pc, xr=nr+pr;
        if (inB(xc,xr) && !bl(S,nc,nr,pc,pr)) res.push({c:xc,r:xr});
      }
    } else res.push({c:nc,r:nr});
  }
  return res;
}
function legalWall(S,o,r,c){
  if (r<0||c<0||r>7||c>7) return false;
  const {hW,vW} = S;
  if (o==='h'){ if (hW[r][c]||(c>0&&hW[r][c-1])||(c<7&&hW[r][c+1])||vW[r][c]) return false; }
  else { if (vW[r][c]||(r>0&&vW[r-1][c])||(r<7&&vW[r+1][c])||hW[r][c]) return false; }
  const A = o==='h'?hW:vW; A[r][c]=1;
  const ok = isFinite(dOf(S,0)) && isFinite(dOf(S,1)); A[r][c]=0; return ok;
}

/* ---- partidas ---- */
const queue = [];
const send = (w,o) => { if (w.readyState===1) w.send(JSON.stringify(o)); };
const leave = w => { const k = queue.indexOf(w); if (k>=0) queue.splice(k,1); };

function startGame(a,b){
  const g = { S:{hW:g8(),vW:g8(),p:[{c:4,r:8,g:0},{c:4,r:0,g:8}],wl:[10,10],turn:0}, pl:[a,b], over:false };
  a.game=g; a.idx=0; b.game=g; b.idx=1;
  const nm = [a.nick,b.nick];
  send(a,{t:'start',me:0,nm}); send(b,{t:'start',me:1,nm});
}
function finish(g,w){
  if (g.over) return; g.over = true;
  const a=g.pl[0].pid, b=g.pl[1].pid, ra=rate(a), rb=rate(b);
  const ea = 1/(1+Math.pow(10,(rb-ra)/400)), da = Math.round(24*((w===0?1:0)-ea));
  rt[a]=ra+da; rt[b]=rb-da; save();
  g.pl.forEach(p => send(p,{t:'over',w,rt:[rt[a],rt[b]],d:[da,-da]}));
}
function play(ws,m){
  const g=ws.game, S=g.S, i=ws.idx;
  if (g.over || !m || S.turn!==i || m.i!==i) return;
  if (m.t==='m'){
    if (!Number.isInteger(m.c)||!Number.isInteger(m.r)||!moves(S,i).some(x=>x.c===m.c&&x.r===m.r)) return;
    S.p[i].c=m.c; S.p[i].r=m.r; m={i,t:'m',c:m.c,r:m.r};
  } else if (m.t==='w'){
    if ((m.o!=='h'&&m.o!=='v')||!Number.isInteger(m.c)||!Number.isInteger(m.r)||S.wl[i]<1||!legalWall(S,m.o,m.r,m.c)) return;
    (m.o==='h'?S.hW:S.vW)[m.r][m.c]=i+1; S.wl[i]--; m={i,t:'w',o:m.o,r:m.r,c:m.c};
  } else return;
  S.turn=1-i;
  g.pl.forEach(p => send(p,{t:'m',m}));
  if (S.p[i].r===S.p[i].g) finish(g,i);
}

/* ---- servidor HTTP (serve o index.html) + WebSocket ---- */
const srv = http.createServer((q,s) => {
  if (q.url==='/health'){ s.writeHead(200); return s.end('ok'); }
  fs.readFile(path.join(__dirname,'index.html'), (e,d) => {
    if (e){ s.writeHead(404); return s.end('index.html não encontrado'); }
    s.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); s.end(d);
  });
});
const wss = new WebSocketServer({ server: srv, maxPayload: 512 });
wss.on('connection', ws => {
  ws.on('message', raw => {
    let d; try { d = JSON.parse(raw); } catch (e) { return; }
    if (d.t==='queue' && typeof d.id==='string' && d.id.length<64){
      leave(ws); ws.pid=d.id;
      ws.nick = String(d.nick||'Jogador').replace(/[<>&"']/g,'').slice(0,16)||'Jogador';
      const k = queue.findIndex(x => x.pid!==ws.pid);
      if (k>=0) startGame(queue.splice(k,1)[0], ws); else queue.push(ws);
    }
    else if (d.t==='cancel') leave(ws);
    else if (d.t==='a' && ws.game) play(ws,d.m);
    else if (d.t==='resign' && ws.game) finish(ws.game,1-ws.idx);
  });
  ws.on('close', () => { leave(ws); const g=ws.game; if (g&&!g.over) finish(g,1-ws.idx); });
});
srv.listen(PORT, () => console.log('Blocade online na porta ' + PORT));
