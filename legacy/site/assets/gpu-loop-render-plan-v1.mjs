// Trusted, constrained render plan for a future GPU looping integration.
// Inputs must have already been uploaded under server-generated filenames.
const visualFile=/^(?:image-[0-9]{1,3}\.(?:png|jpg|jpeg|webp)|video-[0-9]{1,3}\.(?:mp4|mov|webm|mkv))$/;
const audioFile=/^audio-[0-9]{1,3}\.(?:mp3|wav|m4a|aac|ogg|opus|flac|webm)$/;
const bitrates={'640x360':900000,'854x480':900000,'1280x720':2200000,'1920x1080':4500000};

export function loopRenderPlan({visual,audio=null,duration,width,height,fps=30}){
  if(typeof visual!=='string'||!visualFile.test(visual)||audio!==null&&(typeof audio!=='string'||!audioFile.test(audio)))throw Error('Berkas loop tidak valid.');
  const bitrate=bitrates[`${width}x${height}`];
  if(!Number.isInteger(duration)||duration<1||duration>3600||!bitrate||![24,25,30].includes(fps))throw Error('Durasi atau kualitas loop tidak didukung.');
  const isImage=visual.startsWith('image-');
  const args=['-hide_banner','-nostdin','-y',...(isImage?['-loop','1','-framerate',String(fps)]:['-stream_loop','-1']),'-i',`media/${visual}`];
  if(audio)args.push('-stream_loop','-1','-i',`media/${audio}`);
  args.push('-map','0:v:0',...(audio?['-map','1:a:0']:['-an']),'-t',String(duration),'-vf',`scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p`,'-r',String(fps),'-fps_mode','cfr','-c:v','h264_nvenc','-preset','p4','-b:v',String(bitrate),...(audio?['-c:a','aac','-b:a','192k','-ar','44100','-ac','2']:[]),'-movflags','+faststart','out.mp4');
  // The current private output transport is capped at 190 MiB. Refuse plans
  // whose estimated output exceeds it, with headroom for container overhead.
  const estimatedBytes=duration*(bitrate+(audio?192000:0))/8*1.1;
  if(estimatedBytes>180*1024*1024)throw Error('Perkiraan hasil melampaui batas ukuran GPU.');
  return {args,duration,estimatedBytes};
}
