import subprocess,json,os,base64,glob,sys
NS="008b9f2fd53343b3881fde92570eb44b"
files=sorted(glob.glob(os.path.expanduser('~/workspace/webxr-test-app/public/comic-shelf/covers/*.jpg')))
items=[]
for f in files:
 items.append((os.path.basename(f), base64.b64encode(open(f,'rb').read()).decode()))
# pack chunks under 112k base64 chars
chunks=[]; cur=[]; size=0
for k,v in items:
 if cur and size+len(v)>118000: chunks.append(cur); cur=[]; size=0
 cur.append((k,v)); size+=len(v)
if cur: chunks.append(cur)
print('chunks',len(chunks),[len(c) for c in chunks], flush=True)
start=int(sys.argv[1]) if len(sys.argv)>1 else 0
end=int(sys.argv[2]) if len(sys.argv)>2 else len(chunks)
for idx in range(start,end):
 data=dict(chunks[idx])
 code=f"""async () => {{
  const data={json.dumps(data)}; const out=[];
  for(const [k,v] of Object.entries(data)){{
    const bytes=Uint8Array.from(atob(v),c=>c.charCodeAt(0));
    const r=await cloudflare.request({{method:"PUT",path:`/accounts/${{accountId}}/storage/kv/namespaces/{NS}/values/${{encodeURIComponent(k)}}`,body:bytes,contentType:"image/jpeg"}});
    out.push([k,bytes.length,r.success]);
  }}
  return out;
}}"""
 arg=json.dumps({'code':code}); print(idx,'arg',len(arg),flush=True)
 r=subprocess.run(['/opt/hatch/bin/cloudflare','execute','--arguments-json',arg],capture_output=True,text=True)
 print(r.stdout[:1200],r.stderr[:500],flush=True)
 if r.returncode: sys.exit(1)
