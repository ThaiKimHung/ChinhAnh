import http from 'node:http'
import fs from 'node:fs'
import {extname} from 'node:path'
const types={'.html':'text/html; charset=utf-8','.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.jpg':'image/jpeg','.task':'application/octet-stream'}
http.createServer((req,res)=>{
 let p=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html'
 if(!/^(index.html|app.mjs|local\/(sample.jpg|pose.task)|vision_bundle.mjs|wasm\/vision_\w+\.(js|wasm))$/.test(p)){res.writeHead(404).end();return}
 if(/^(wasm|vision)/.test(p))p='../node_modules/@mediapipe/tasks-vision/'+p
 const file=new URL(p,import.meta.url)
 if(!fs.existsSync(file)){res.writeHead(404).end();return}
 res.setHeader('Content-Type',types[extname(p)])
 fs.createReadStream(file).pipe(res)
}).listen(4179,'127.0.0.1')
