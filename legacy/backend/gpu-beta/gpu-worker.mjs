// Single-process worker. Atomic database claims prevent duplicate starts even
// if wake() is called repeatedly. Restart recovery runs before accepting work.
export class GpuWorker {
  constructor({jobs,onError=()=>{}}){this.jobs=jobs;this.onError=onError;this.running=false;this.closed=false}
  wake(){if(!this.running&&!this.closed){this.running=true;queueMicrotask(()=>void this.drain())}}
  async drain(){
    let fault=false;
    try{while(!this.closed){const next=this.jobs.nextReserved();if(!next)break;try{await this.jobs.run(next.owner,next.id)}catch{fault=true;this.onError('GPU job failed to start');break}}}
    finally{this.running=false;if(!fault&&!this.closed&&this.jobs.nextReserved())this.wake()}
  }
  close(){this.closed=true}
}
