"""The Last Watch. Original slow air in D minor for two violins, viola and cello."""
import random, subprocess, fluidsynth
rng = random.Random(1916)
s = fluidsynth.Synth(gain=.58, samplerate=44100.)
sf = s.sfload('/usr/share/sounds/sf2/TimGM6mb.sf2')
for ch, pan in enumerate([36,53,78,93]):
    s.program_select(ch,sf,0,[40,40,41,42][ch])
    s.cc(ch,10,pan)
    s.cc(ch,91,73)
# Three beats per bar. The second violin answers the first in the middle strain.
melody = [
 [74,76,77],[81,79],[77,76,74],[73],
 [74,77],[76,74,72],[70,69,67],[69],
 [77,79,81],[82,81],[79,77,76],[77],
 [74,70],[69,74,76],[76,73],[74],
]
harmony = [(50,57,65),(45,57,64),(46,58,65),(45,57,64),
 (43,58,62),(41,57,60),(43,55,62),(45,52,61),
 (38,57,65),(46,53,62),(48,55,64),(41,57,60),
 (43,55,62),(50,57,65),(45,55,61),(38,57,65)]
events=[]
t=0
for section in range(3):
    for bar,(line,chord) in enumerate(zip(melody,harmony)):
        beat=60/[59,64,55][section]*(1.17 if bar%4==3 else 1)*rng.uniform(.98,1.02)
        swell=[0,5,9,2][bar%4]+[0,6,-4][section]
        def bow(ch,key,start,length,vel):
            at=t+start*beat+rng.uniform(.01,.045)
            events.extend([(at,ch,key,vel+swell),(at+length*beat-.045,ch,key,0)])
        bow(3,chord[0],0,3,49)
        bow(2,chord[1],0,2.94,41)
        lead=int(section==1 and bar<8)
        bow(1-lead,chord[2]+12*lead,0,2 if bar%4==3 else 3,43)
        if bar%4==3 and bar<15: bow(1-lead,melody[bar+1][0]-12,2,.96,46)
        rhythm={1:[3],2:[2,1],3:[1.5,.5,1]}[len(line)]
        start=0
        for j,(key,dur) in enumerate(zip(line,rhythm)):
            bow(lead,key-12*lead,start,dur,65-j*4)
            start+=dur
        t+=beat*3
with subprocess.Popen(['ffmpeg','-loglevel','error','-y','-f','s16le','-ar','44100','-ac','2','-i','-','-af','highpass=f=45,loudnorm=I=-20:TP=-3:LRA=12','-ar','44100','-b:a','160k','public/music/last-light.mp3'],stdin=subprocess.PIPE) as out:
    frame=0
    for at,ch,key,vel in sorted(events):
        end=int(at*44100)
        if end>frame: out.stdin.write(s.get_samples(end-frame).tobytes())
        frame=end
        if vel: s.noteon(ch,key,vel)
        else: s.noteoff(ch,key)
    out.stdin.write(s.get_samples(44100*4).tobytes())
assert out.returncode==0
s.delete()
