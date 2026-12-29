import { scene } from './brand.js';
document.getElementById('scene').innerHTML = scene();
const go = document.getElementById('go');
// #u=… силкаи шахсии касест, онро гум накунем
go.href = `https://${location.hostname}:8443/${location.hash}`;
fetch('/api/info').then((r) => r.json()).then((i) => { go.href = `https://${location.hostname}:${i.httpsPort}/${location.hash}`; }).catch(() => {});
