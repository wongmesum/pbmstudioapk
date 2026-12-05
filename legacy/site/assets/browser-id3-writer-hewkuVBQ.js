// ID3v2.3 writer for MP3 metadata used by the editor.
const concat = (...parts) => { const n=parts.reduce((a,b)=>a+b.length,0), out=new Uint8Array(n); let pos=0; for(const p of parts){out.set(p,pos);pos+=p.length} return out; };
const ascii = text => Uint8Array.from(String(text), c => c.charCodeAt(0)&255);
const integer = n => new Uint8Array([(n>>>24)&255,(n>>>16)&255,(n>>>8)&255,n&255]);
const utf16 = value => {const text=String(value ?? ''), out=new Uint8Array(2+text.length*2);out[0]=255;out[1]=254;for(let i=0;i<text.length;i++){const c=text.charCodeAt(i);out[2+i*2]=c&255;out[3+i*2]=c>>>8}return out};
const bytes = value => value instanceof Uint8Array ? value : value instanceof ArrayBuffer ? new Uint8Array(value) : ArrayBuffer.isView(value) ? new Uint8Array(value.buffer,value.byteOffset,value.byteLength) : new Uint8Array();
export class ID3Writer {
 constructor(buffer){this.audio=bytes(buffer);this.frames=[];this.tagged=null}
 setFrame(id,value){if(!/^[A-Z0-9]{4}$/.test(id))return this;let data;
  if(id==='COMM'||id==='USLT'){const lang=ascii((value.language||'eng').slice(0,3).padEnd(3,' '));data=concat(new Uint8Array([1]),lang,utf16(value.description||''),new Uint8Array([0,0]),utf16(id==='USLT'?value.lyrics:value.text));}
  else if(id==='TXXX'){data=concat(new Uint8Array([1]),utf16(value.description||''),new Uint8Array([0,0]),utf16(value.value));}
  else if(id==='APIC'){const image=bytes(value.data);if(!image.length)return this;const mime=image[0]===137?'image/png':'image/jpeg';data=concat(new Uint8Array([1]),ascii(mime),new Uint8Array([0,value.type??3]),utf16(value.description||''),new Uint8Array([0,0]),image);}
  else if(id.startsWith('T'))data=concat(new Uint8Array([1]),utf16(Array.isArray(value)?value.join('/') : value));
  else return this;
  this.frames.push(concat(ascii(id),integer(data.length),new Uint8Array(2),data));return this;
 }
 addTag(){const payload=concat(...this.frames),n=payload.length;if(n>0x0fffffff)throw Error('ID3 tag too large');const header=new Uint8Array([73,68,51,3,0,0,(n>>>21)&127,(n>>>14)&127,(n>>>7)&127,n&127]);this.tagged=concat(header,payload,this.audio);return this}
 getBlob(){if(!this.tagged)this.addTag();return new Blob([this.tagged],{type:'audio/mpeg'})}
}
