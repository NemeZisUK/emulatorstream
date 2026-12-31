# music.sh: sound card presets (inside CT 128). Needs /tmp/sfchk/usr/share/sounds/sf2/TimGM6mb.sf2.
# Results in /work/uzdoom/test/music/ (one WAV per preset + a live switch run).
cd /work/uzdoom/test
SF=/tmp/sfchk/usr/share/sounds/sf2/TimGM6mb.sf2
mkdir -p sys/uzdoom music
ln -sf /work/uzdoom/uzdoom/build-lr/*.pk3 sys/uzdoom/ 2>/dev/null
rm -rf music/* save sys/uzdoom/soundfonts
mkdir -p sys/uzdoom/soundfonts && cp $SF sys/uzdoom/soundfonts/TimGM6mb.sf2
printf 'doom.wad\n-warp 1 1\n-skill 3\n' > e1m1.m3u
export LRTEST_SYSTEM=$PWD/sys LRTEST_SAVE=$PWD/save EGL_PLATFORM=surfaceless
CORE=/work/uzdoom/uzdoom/build-lr/uzdoom_libretro.so

stats() { python3 - "$1" <<'EOF'
import sys,wave,struct,math
w=wave.open(sys.argv[1]);n=w.getnframes();d=w.readframes(n);ch=w.getnchannels()
s=struct.unpack('<%dh'%(len(d)//2),d)
skip=ch*w.getframerate()*1
s=s[skip:]
if not s: print('empty');sys.exit()
L=s[0::2];R=s[1::2]
rms=lambda a: math.sqrt(sum(x*x for x in a)/len(a))
peak=max(abs(x) for x in s); clip=sum(1 for x in s if abs(x)>=32767)
side=math.sqrt(sum((l-r)**2 for l,r in zip(L,R))/len(L))
print('rmsL=%.0f rmsR=%.0f side=%.0f peak=%d clipped=%d secs=%.1f'%(rms(L),rms(R),side,peak,clip,n/w.getframerate()))
EOF
}

run() { # name option frames [extra-opts]
  rm -rf save; mkdir -p save
  local t0=$(date +%s%N)
  LRTEST_WAV=$PWD/music/$1.wav LRTEST_OPT="0:uzdoom_music=$2${4:+;$4}" timeout 400 ./lrtest $CORE e1m1.m3u $3 "" > music/$1.log 2>&1
  local rc=$? ms=$(( ($(date +%s%N)-t0)/1000000 ))
  echo "== $1 exit=$rc ${ms}ms for $3 frames"
  grep -oE "music: .*|sound font: .*|no sound font.*|no cvar .*|\] set (snd_mididevice|adl_bank|fluid_patchset) .*" music/$1.log | sort | uniq -c | head -12
  stats music/$1.wav
}

for p in sb16 sb16_4op adlib awe32 soundfont opn; do run $p $p 600; done
run oldvalue opl 300
# live switch: SB16 → AWE32 at frame 300
run live sb16 600 "300:uzdoom_music=awe32"
rm -rf sys/uzdoom/soundfonts
run nofont awe32 300
