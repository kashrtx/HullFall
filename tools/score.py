"""Render the four voyage cues with pyFluidSynth, TimGM6mb and ffmpeg."""
import random
import subprocess
import fluidsynth

# Scale degree bass progressions and two-bar melodic cells, in concert pitch.
scores = [
    ('headlands', 84, 50, [0,4,5,3,0,1,4,4,5,2,3,0,1,4,0,0],
     [[7,9,11,12,11,9],[11,14,13,11,9,8],[9,8,7,6,7,9],[12,11,9,8,7,7]]),
    ('westward', 72, 53, [0,3,1,4,2,5,3,4,0,6,5,2,3,4,0,0],
     [[11,9,7,8,10,9],[8,11,12,13,11,8],[9,10,11,14,12,11],[10,9,8,6,7,7]]),
    ('night-watch', 62, 50, [0,5,2,6,3,0,1,4,0,2,5,3,1,4,0,0],
     [[9,8,7,4,6,7],[11,10,9,8,6,4],[7,9,12,11,10,8],[8,7,6,4,5,7]]),
    ('last-light', 56, 48, [0,0,5,3,1,1,4,4,5,5,3,1,0,6,4,0],
     [[11,8,7,6,5,4],[8,7,5,4,3,1],[9,8,6,5,4,3],[4,5,4,1,0,0]])
]
for index,(title,bpm,root,bass,cells) in enumerate(scores):
    rng = random.Random(1912 + index)
    scale = [0,2,4,5,7,9,11] if index < 2 else [0,2,3,5,7,8,10]
    synth = fluidsynth.Synth(gain=0.5, samplerate=44100.)
    sf = synth.sfload('/usr/share/sounds/sf2/TimGM6mb.sf2')
    for ch,(program,pan) in enumerate([(43,62),(48,38),(49,87),(60,48),(68,74),(46,31),(73,92),(42,82)]):
        synth.program_select(ch,sf,0,program)
        synth.cc(ch,10,pan)
        synth.cc(ch,91,59)
    events = []
    def note(ch, start, duration, degree, velocity):
        key = root + 12*(degree//7) + scale[degree%7]
        frame = int((start*60/bpm + rng.uniform(.02,.054))*44100)
        events.extend([(frame,ch,key,velocity+rng.randint(-3,3)),(frame+int(duration*60/bpm*44100),ch,key,0)])
    for bar in range(48):
        t = 4*bar
        d = bass[bar%16]
        if d > 3: d -= 7
        section = bar//16
        power = [0,8,15,4,12,0][bar//8]
        note(0,t,3.82,d-7,44+power)
        for j,interval in enumerate([0,2,4]):
            note(1 if j else 2,t,3.9,d+interval+7,37+power)
        if bar%8 < 6 and index != 3:
            for j,k in enumerate([0,4,7,9,11,9] if index == 0 else [0,7,9,11]):
                note(5,t+j*.5,1.3,d+k,43+power-j)
        if index == 3 or section == 1:
            for j in [0,2,2.75]:
                note(7,t+j,.57,d if j!=2 else d+4,47+power)
        if bar%2 == 0 and bar%16 != 14:
            cell = cells[(bar//2+section)%4]
            lead = [[3,4,3],[4,6,3],[7,4,7],[7,3,7]][index][section]
            for j,(beat,length) in enumerate([(0,1.4),(1.5,.44),(2,1.85),(4,1),(5,.95),(6,1.75)]):
                if section == 1 and j == 1: continue
                note(lead,t+beat,length,cell[j]-(7 if lead in [3,7] else 0),[65,54,60,68,60,52][j]+power)
            if section == 2 and index < 2:
                note(6,t+4,2.8,d+11,49)
    out = subprocess.Popen(['ffmpeg','-loglevel','error','-y','-f','s16le','-ar','44100','-ac','2','-i','-',
        '-af','highpass=f=32,loudnorm=I=-19:TP=-2:LRA=12','-ar','44100','-b:a','160k','public/music/'+title+'.mp3'],stdin=subprocess.PIPE)
    cursor = 0
    for frame,ch,key,vel in sorted(events):
        if frame>cursor: out.stdin.write(synth.get_samples(frame-cursor).tobytes())
        cursor=frame
        if vel: synth.noteon(ch,key,vel)
        else: synth.noteoff(ch,key)
    out.stdin.write(synth.get_samples(44100*4).tobytes())
    out.stdin.close()
    assert out.wait()==0
    synth.delete()
