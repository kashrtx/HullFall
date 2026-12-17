"""Last Light, an original lament in D minor. Run from the project root with
python tools/quartet.py /path/to/VSCO-2-CE [cue] (VSCO 2 CE master, CC0,
https://github.com/sgossner/VSCO-2-CE). Requires NumPy, SciPy and ffmpeg.
"""
import re
import subprocess
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
from scipy import signal
from scipy.io import wavfile

rate = 44100
rng = np.random.default_rng(1912)
# Bass, viola, violin section and solo. Each solo pair gives pitch and
# duration in quarter notes. Zero leaves a breath between phrases.
score = [
    (38,57,65, [(81,2.75),(79,.5),(77,.75)]),
    (36,57,64, [(77,1.5),(76,2.5)]),
    (34,53,62, [(0,.5),(74,1),(76,.5),(77,2)]),
    (33,52,61, [(74,2.5),(73,1.5)]),
    (31,50,58, [(74,1.5),(69,.5),(70,2)]),
    (38,53,57, [(69,2.5),(65,1),(64,.5)]),
    (33,55,62, [(64,2),(65,.75),(64,1.25)]),
    (33,52,61, [(61,2.75),(0,1.25)]),

    (38,57,65, [(69,.75),(74,2.5),(76,.75)]),
    (41,57,60, [(77,2),(76,.75),(72,1.25)]),
    (43,58,62, [(70,1),(74,1),(81,2)]),
    (41,57,62, [(79,1.75),(77,1.5),(76,.75)]),
    (40,55,58, [(74,2.75),(70,1.25)]),
    (33,52,61, [(69,1.5),(73,1.5),(76,1)]),
    (34,53,62, [(81,2.5),(79,.75),(77,.75)]),
    (36,55,64, [(76,2.5),(0,1.5)]),

    (38,57,65, [(81,3),(84,1)]),
    (34,53,62, [(86,2.5),(84,.5),(82,1)]),
    (31,55,62, [(81,1.75),(79,1.5),(77,.75)]),
    (33,52,61, [(76,2),(73,1),(69,1)]),
    (34,53,62, [(77,1),(81,2),(82,1)]),
    (43,58,62, [(81,2.5),(79,1.5)]),
    (33,55,64, [(77,2),(76,1.25),(74,.75)]),
    (33,52,61, [(73,3),(0,1)]),

    (38,57,65, [(74,2.5),(76,.5),(77,1)]),
    (36,57,64, [(77,1.75),(76,2.25)]),
    (34,53,62, [(74,2),(69,1),(70,1)]),
    (31,50,58, [(67,2.5),(0,1.5)]),
    (33,53,62, [(69,2),(74,2)]),
    (33,52,61, [(74,2.5),(73,1.5)]),
    (38,53,57, [(74,3.5),(0,.5)]),
    (38,50,57, [(0,4)]),
]
levels = [.67,.52,.60,.45, .57,.45,.42,.32,
          .51,.62,.74,.68, .56,.68,.78,.48,
          .88,1,.86,.68, .87,.79,.72,.48,
          .54,.48,.43,.35, .44,.36,.32,.19]
durations = np.tile([4.9,5.1,4.85,5.55],8)
durations[16:23] *= .92
durations[-4:] *= 1.12
mix = np.zeros((int((sum(durations)+4)*rate),2),np.float32)
bank = {part:{} for part in ('susvib','ViolaEns','VlnEns','LLVln','MOHorn')}
for path in sorted(Path(sys.argv[1]).rglob('*.wav')):
    part = path.name.split('_')[0]
    if part not in bank or not re.search(r'(ArcoVib|sus|sus[vV]ib)_.*_(p|v1|v1_1).wav$',path.name):
        continue
    note, sharp, octave = re.search(r'_([A-G])(#?)(\d)_',path.name).groups()
    key = 12*(int(octave)+(1 if part=='LLVln' else 2))+'C D EF G A B'.index(note)+bool(sharp)
    bank[part][key] = path


@lru_cache(None)
def recording(path):
    sr, data = wavfile.read(path)
    data = data.astype(np.float32)
    return sr, data / np.sqrt(np.mean(data[sr:4*sr]**2))


def bow(part, key, start, length, level, pan):
    solo = part == 'LLVln'
    root = min(bank[part],key=lambda k:abs(k-key))
    sr, data = recording(bank[part][root])
    attack = min(length*.34, .29 if solo else .68)
    release = min(length*.45, .38 if solo else .76)
    start += rng.uniform(-.04,.04) - attack*.43
    t = np.arange(int(rate*(length+release*.55+attack*.43)))/rate
    # Ease into the pitch and let each bow swell independently.
    drift = rng.uniform(-.045,.045) - (.16 if solo else .035)*np.exp(-t/.09)
    pos = sr*rng.uniform(.38,1.25) + np.cumsum(2**((key-root+drift)/12))*sr/rate
    idx = pos.astype(int)
    sound = data[idx]+(data[idx+1]-data[idx])*(pos-idx)[:,None]
    env = np.sin(np.pi/2*np.clip(np.minimum(t/attack,(t[-1]-t)/release),0,1))**2
    env *= .57+.43*np.sin(np.pi*(t/t[-1])**rng.uniform(.66,1.4))
    at = round(start*rate)
    mix[at:at+len(t)] += sound*(env*level)[:,None]*np.sqrt([1-pan,1+pan])


# The horn carries the ship's call. Each row gives the bass, inner parts,
# horn and high string answer. The reprise brings the answer forward.
voyages = {
    'horizon': [
        (38,57,66,62,69),(45,57,64,61,76),(47,54,62,59,74),(43,55,62,59,71),
        (40,55,64,59,67),(45,57,64,61,69),(38,54,62,57,66),(38,57,66,62,0),
        (43,55,62,59,74),(42,57,62,57,76),(40,55,64,59,79),(45,57,64,61,76),
        (47,54,62,62,74),(43,55,62,59,71),(45,52,61,57,69),(38,54,62,50,74)],
    'mist': [
        (38,57,64,0,69),(38,53,60,0,67),(36,55,62,55,64),(36,52,59,52,0),
        (34,53,60,53,65),(41,57,60,0,64),(43,55,62,0,69),(43,58,62,55,67),
        (38,57,65,53,64),(40,55,62,55,0),(41,57,60,57,72),(36,55,64,0,67),
        (34,53,62,0,65),(31,50,58,55,62),(33,52,62,57,64),(38,57,64,50,0)],
    'squall': [
        (38,57,65,50,76),(38,58,67,55,74),(38,57,64,57,73),(38,53,62,0,69),
        (34,53,62,53,69),(31,50,58,55,70),(33,52,61,57,76),(33,55,64,0,73),
        (38,53,62,57,77),(36,55,63,55,75),(34,53,62,53,74),(31,55,62,58,70),
        (28,55,58,52,67),(33,52,61,57,64),(38,57,65,50,62),(38,57,64,0,0)],
}
cue = sys.argv[2] if len(sys.argv)>2 else 'last-light'
if cue == 'narrow-passage':
    # Contrary motion over a quiet, uneven cello pulse. Tension comes
    # from the tightening intervals, with no percussion or impact sting.
    time = .4
    for i,(bass,inner,top) in enumerate([
        (38,57,64),(38,58,65),(38,57,65),(38,55,64),
        (34,53,64),(34,55,65),(33,55,62),(33,53,61),
        (38,53,64),(38,55,65),(38,57,67),(38,58,69),
        (31,58,69),(31,57,67),(33,55,65),(33,52,64),
        (38,53,62),(38,52,62),(38,53,64),(38,57,64),
    ]):
        bar = 3.9 - .047*min(i,14)
        level = .47+.2*np.sin(np.pi*i/20)
        for beat,weight in [(0,1),(.28,.57),(.54,.84),(.8,.42)]:
            bow('susvib',bass,time+bar*beat,bar*.21,level*weight,.18)
        bow('ViolaEns',inner,time+.13,bar,level*.52,-.05)
        bow('VlnEns',top,time+.32,bar,level*.38,-.29)
        if 5<=i<=15:
            bow('ViolaEns',bass+12,time+.73,bar*.78,level*.36,.29)
        time += bar
    mix = mix[:int((time+3.5)*rate)]
elif cue == 'night-watch':
    # Nocturne in F. A four-note call crosses from the violas to the
    # violins. The final answer falls away over an open fifth.
    watch = [
        (41,53,60,()), (41,57,60,(65,67)), (38,53,62,(69,)), (36,55,64,(67,65)),
        (34,53,62,(65,)), (41,57,60,()), (43,55,58,(62,65)), (36,55,60,(64,)),
        (38,53,57,(60,62)), (33,52,60,(64,)), (34,53,58,(62,60)), (41,53,60,()),
        (43,55,62,(70,69)), (40,55,60,(67,)), (41,57,60,(65,69)), (45,57,64,(72,)),
        (46,53,62,(72,70)), (43,58,62,(69,67)), (36,55,64,(65,64)), (41,57,60,()),
        (38,53,57,(62,64)), (34,53,62,(65,)), (31,50,58,(62,)), (36,55,60,()),
        (41,53,60,(65,67)), (45,57,60,(69,)), (46,53,62,(67,65)), (41,57,60,()),
        (38,53,57,(64,65)), (43,55,58,(62,)), (36,55,60,(65,64)), (41,57,60,(65,)),
        (34,53,62,(60,)), (36,52,55,()), (41,53,57,(60,)), (41,53,60,()),
    ]
    time = .58
    for i,(bass,inner,upper,line) in enumerate(watch):
        bar = [4.25,4.12,4.32,4.77][i%4] * rng.uniform(.98,1.02)
        level = [.47,.54,.45,.62,.66,.44,.53,.48,.34][i//4]
        bow('susvib',bass,time,bar,level*.78,.25)
        bow('ViolaEns',inner,time+.09,bar,level*.53,.09)
        if i not in (0,11,23,35):
            bow('VlnEns',upper,time+.18,bar-.14,level*.42,-.32)
        for j,key in enumerate(line):
            offset = [.28,bar*.62][j]
            end = bar if j==len(line)-1 else bar*.62
            part = 'ViolaEns' if i<12 or i>=28 else 'VlnEns'
            bow(part,key,time+offset,end-offset,level*.74,-.12)
        time += bar
    mix = mix[:int((time+3.5)*rate)]
    # Soften bow presence without obscuring the moving inner voices.
    mix = signal.sosfilt(signal.butter(2,4300,fs=rate,output='sos'),mix,axis=0).astype('f')
elif cue in voyages:
    storm = cue == 'squall'
    time = .55
    for i,(bass,inner,upper,horn,answer) in enumerate(voyages[cue]*2):
        bar = (3.55 if storm else 4.65)*rng.uniform(.96,1.04)
        volume = (.43+.34*np.sin(np.pi*(i%8)/8))*(.83 if i<16 else 1)
        bow('ViolaEns',inner,time,bar,volume*.58,.18)
        bow('VlnEns',upper,time+.09,bar,volume*.59,-.32)
        if storm and i%8<7:
            for j,step in enumerate([0,12,0]):
                bow('susvib',bass+step,time+j*bar/3,bar/3,volume*(.92-.14*j),.23)
        else:
            bow('susvib',bass,time,bar,volume,.23)
        if horn and (i<16 or i%4<2):
            bow('MOHorn',horn,time+.25,bar*.87,volume*.68,.08)
        if answer and (i>=16 or i%4>=2):
            bow('LLVln' if cue=='mist' else 'VlnEns',answer,time+.44,bar*.89,volume*.58,-.14)
        time += bar
    mix = mix[:int((time+3.5)*rate)]
elif cue!='last-light':
    raise ValueError(cue)
else:
    time = .45
    for i, ((bass,inner,upper,line),duration,volume) in enumerate(zip(score,durations,levels)):
        bow('susvib',bass,time,duration,volume*.91,.24)
        bow('ViolaEns',inner,time+.08,duration-.08,volume*.58,.12)
        if i not in (0,1,7,27,31):
            bow('VlnEns',upper,time+.14,duration-.14,volume*.49,-.34)
        if 16 <= i <= 22:
            bow('susvib',bass+12,time+.12,duration-.15,volume*.44,.06)
        beat = 0
        for note, count in line:
            if note:
                bow('LLVln',note,time+beat*duration/4,count*duration/4,
                    volume*rng.uniform(.88,1.04),-.13)
            beat += count
        time += duration

# Stereo room with a short predelay and a darker, longer low end.
t = np.arange(3*rate)/rate
for side in range(2):
    ir = rng.normal(size=len(t))*np.exp(-2.45*t)
    ir[t<.034] = 0
    ir = signal.sosfilt(signal.butter(2,3900,fs=rate,output='sos'),ir)
    ir *= .26/np.linalg.norm(ir)
    mix[:,side] += signal.oaconvolve(mix[:,side],ir.astype('f'))[:len(mix)]
mix[-rate:] *= np.linspace(1,0,rate)[:,None]
subprocess.run(['ffmpeg','-loglevel','error','-y','-f','f32le','-ar',str(rate),
                '-ac','2','-i','-','-af','highpass=f=42,lowpass=f=12500,loudnorm=I=-20:TP=-3:LRA=14',
                '-ar',str(rate),'-b:a','256k',f'public/music/{cue}.mp3'],
               input=mix.tobytes(),check=True)
