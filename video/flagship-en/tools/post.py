"""Verify both streams, extract decoded keyframes, and build the contact sheet.
Run inside the production directory. Only fixed local media and tool paths are used.
"""
import argparse
import array
import json
import math
import os
from pathlib import Path
import subprocess
import wave
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
BIN = ROOT / 'node_modules/@remotion/compositor-darwin-arm64'
OUT = ROOT / 'deliverables'
REVIEW = ROOT / '.review'
FONT = ROOT / 'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'
SHOTS = [(3.75,'The opening'),(7.8,'More capable models'),(11.65,'Reasoning'),(20.2,'Ask'),
         (30.55,'Build'),(35.55,'Split View'),(40.9,'Following Build'),(46.85,'The horizon'),
         (54.65,'The signature'),(58.65,'Helmer')]
ENV = {**os.environ, 'DYLD_LIBRARY_PATH':str(BIN)}

def tool(name, args, capture=False):
    result = subprocess.run([str(BIN/name),*map(str,args)],env=ENV,check=True,
                            stdout=subprocess.PIPE if capture else None)
    return result.stdout

def frame(path, time, target, width=None):
    opts = ['-vf',f'scale={width}:-2'] if width else []
    tool('ffmpeg',['-v','error','-y','-ss',f'{time:.6f}','-i',path,'-map','0:v:0',
                   '-frames:v',1,*opts,'-update','1',target])

def decoded_audio(path):
    target = REVIEW / (path.stem+'-audio.wav')
    tool('ffmpeg',['-v','error','-y','-i',path,'-vn','-c:a','pcm_s16le','-ar','48000',target])
    return target

def read_voice(source,time):
    source.setpos(round(time*48000))
    data=array.array('h',source.readframes(4800))
    return data[::12]

def validate(path, width):
    doc=json.loads(tool('ffprobe',['-v','error','-show_streams','-show_format','-of','json',path],True))
    video,audio = (next(x for x in doc['streams'] if x['codec_type']==k) for k in ['video','audio'])
    assert len(doc['streams']) == 2 and video['codec_name']=='h264' and video['pix_fmt']=='yuv420p'
    assert (video['width'],video['height'])==(width,width*9//16)
    assert video['avg_frame_rate']==video['r_frame_rate']=='60/1' and int(video['nb_frames'])==3600
    assert video['color_space']=='bt709' and audio['codec_name']=='aac' and audio['channels']==2
    for stream in (video,audio):
        assert abs(float(stream['start_time']))<1/60 and abs(float(stream['duration'])-60)<1/60
    # Full decode with fatal error handling covers corrupt media beyond sampled stills.
    tool('ffmpeg',['-v','error','-xerror','-i',path,'-map','0:v','-map','0:a','-c:v','rawvideo','-threads:v','1','-c:a','pcm_s16le','-f','null','-'])
    decoded=decoded_audio(path)
    with wave.open(str(ROOT/'public/score.wav')) as original, wave.open(str(decoded)) as presented:
        similarities=[]
        for t in (2.12,14.2,23.13,32.48,40.16,50.57,57.76):
            a,b=read_voice(original,t),read_voice(presented,t)
            similarities.append(sum(x*y for x,y in zip(a,b))/math.sqrt(sum(x*x for x in a)*sum(y*y for y in b)))
        assert min(similarities)>.96,similarities
    print(path.name,video['width'],video['height'],video['profile'],video['level'],
          video['color_space'],video['avg_frame_rate'],video['nb_frames'],video['duration'],
          audio['codec_name'],audio['sample_rate'],audio['bit_rate'],audio['duration'],
          'min waveform correlation',round(min(similarities),5),'audio/video start',audio['start_time'],video['start_time'],flush=True)
    return doc

def sheet(pairs,dest,compact=False):
    w=420 if compact else 720
    h=w*9//16; gap=14 if compact else 32; cols=5 if compact else 2
    labelh=28 if compact else 57;top=gap if compact else 106
    rows=(len(pairs)+cols-1)//cols
    canvas=Image.new('RGB',(gap+(w+gap)*cols,top+rows*(h+labelh+gap)),(16,20,27))
    draw=ImageDraw.Draw(canvas)
    font=ImageFont.truetype(str(FONT),15 if compact else 24)
    if not compact:
        draw.text((gap,31),'Helmer 5',font=ImageFont.truetype(str(FONT),42),fill='#f4f5f6')
        draw.text((canvas.width-gap,47),'Launch film     /     Selected frames',font=font,fill='#b4bfcd',anchor='ra')
    for i,(path,time,label) in enumerate(pairs):
        x=gap+(i%cols)*(w+gap);y=top+(i//cols)*(h+labelh+gap)
        with Image.open(path) as im: canvas.paste(im.convert('RGB').resize((w,h),Image.Resampling.LANCZOS),(x,y))
        stamp=f'{int(time):02d}s  {round((time%1)*60):02d}f'
        draw.text((x,y+h+7),label,font=font,fill='#e3e7ed')
        draw.text((x+w,y+h+7),stamp,font=font,fill='#aab7c6',anchor='ra')
    canvas.save(dest)

def run(mode):
    REVIEW.mkdir(exist_ok=True)
    is_master=mode=='master'
    stem='helmer-5-launch-'+('master-4k' if is_master else 'preview-1080p')
    path=OUT/(stem+'.mp4')
    report=validate(path,3840 if is_master else 1920)
    (REVIEW/(stem+'.json')).write_text(json.dumps(report,indent=2))
    pairs=[]
    for i,(time,title) in enumerate(SHOTS):
        dest=(OUT/'keyframes' if is_master else REVIEW)/(f'{i+1:02d}-'+title.lower().replace(' ','-')+'.png')
        frame(path,time,dest,None if is_master else 800)
        pairs.append((dest,time,title))
    sheet(pairs,OUT/'helmer-5-contact-sheet.png' if is_master else REVIEW/'preview-contact.png')
    if not is_master:
        transitions=[]
        for cut in [5.6,9.5,13.7,23.1,32.6,38.1,42.8,50.0,56.9]:
            for delta in [-.6,-.25,0,.35,.85]:
                t=cut+delta; dest=REVIEW/f'transition-{t:.2f}.jpg'
                frame(path,t,dest,420);transitions.append((dest,t,''))
        sheet(transitions,REVIEW/'transitions.jpg',True)
if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('mode',choices=['preview','master'])
    run(parser.parse_args().mode)
