/*
** lr_sound.cpp
** Software sound renderer of the EmulatorStream UZDoom core.
**
** Sound effects and streams (music, movies) are mixed on the main thread,
** one block per retro_run, and handed to the libretro audio callback.
**
** Copyright 2026 EmulatorStream contributors
** SPDX-License-Identifier: GPL-3.0-or-later
*/

#include <math.h>
#include <string.h>

#include <vector>

#include "lr_core.h"
#include "i_sound.h"
#include "s_soundinternal.h"
#include "printf.h"

namespace
{

const int kRate = 48000;
const int kMaxVoices = 128;
const float kWaterPitch = 0.7937005f; // 2^(-1/3), same as the OpenAL renderer

struct Sample
{
	std::vector<float> data; // interleaved
	int channels = 1;
	int rate = kRate;
	uint32_t frames = 0;
	uint32_t loopStart = 0, loopEnd = 0;
};

struct Voice
{
	bool active = false;
	Sample *sample = nullptr;
	double pos = 0;
	float pitch = 1, volume = 1;
	bool loop = false, is3d = false, area = false;
	bool pausable = true, reverb = true, held = false, ended = false;
	FVector3 position;
	float gainL = 1, gainR = 1; // gains used by the last mixed block
};

class LibretroStream;

class LibretroSoundRenderer : public SoundRenderer
{
public:
	Voice voices[kMaxVoices];
	std::vector<LibretroStream *> streams;
	float sfxVolume = 1, musicVolume = 1;
	int sfxPaused = 0;
	EInactiveState inactive = INACTIVE_Active;
	bool syncing = false;
	SoundListener listener = {};
	bool inWater = false;
	float lpL = 0, lpR = 0;
	std::vector<float> busDry, busWet, streamBuf;

	LibretroSoundRenderer() { listener.valid = false; }
	~LibretroSoundRenderer();

	void SetSfxVolume(float volume) override { sfxVolume = volume; }
	void SetMusicVolume(float volume) override { musicVolume = volume; }
	void UpdateMusicParams() override {}

	SoundHandle LoadSound(uint8_t *sfxdata, int length, int def_loop_start, int def_loop_end) override;
	SoundHandle LoadSoundRaw(uint8_t *sfxdata, int length, int frequency, int channels, int bits, int loopstart, int loopend = -1) override;
	void UnloadSound(SoundHandle sfx) override;
	unsigned int GetMSLength(SoundHandle sfx) override;
	unsigned int GetSampleLength(SoundHandle sfx) override;
	float GetOutputRate() override { return (float)kRate; }

	SoundStream *CreateStream(SoundStreamCallback callback, int buffbytes, SampleType stype, ChannelConfig chans, int samplerate, void *userdata) override;

	FISoundChannel *StartSound(SoundHandle sfx, float vol, float pitch, int chanflags, FISoundChannel *reuse_chan, float startTime) override;
	FISoundChannel *StartSound3D(SoundHandle sfx, SoundListener *listener, float vol, FRolloffInfo *rolloff, float distscale, float pitch, int priority, const FVector3 &pos, const FVector3 &vel, int channum, int chanflags, FISoundChannel *reuse_chan, float startTime) override;
	void StopChannel(FISoundChannel *chan) override;
	void ChannelVolume(FISoundChannel *chan, float volume) override;
	void ChannelPitch(FISoundChannel *chan, float pitch) override;
	void MarkStartTime(FISoundChannel *chan, float startTime) override;
	unsigned int GetPosition(FISoundChannel *chan) override;
	float GetAudibility(FISoundChannel *chan) override;
	void Sync(bool sync) override;
	void SetSfxPaused(bool paused, int slot) override;
	void SetInactive(EInactiveState state) override { inactive = state; }
	void UpdateSoundParams3D(SoundListener *listener, FISoundChannel *chan, bool areasound, const FVector3 &pos, const FVector3 &vel) override;
	void UpdateListener(SoundListener *l) override;
	void UpdateSounds() override;
	bool IsValid() override { return true; }
	void PrintStatus() override;
	void PrintDriversList() override {}
	FString GatherStats() override;

	void Mix(int16_t *out, int frames);
	void RemoveStream(LibretroStream *s);

private:
	Voice *FreeVoice(int priority, float distSqr, bool stealAlways);
	FISoundChannel *Start(Voice *v, SoundHandle sfx, float vol, float pitch, int chanflags, FISoundChannel *reuse_chan, float startTime);
	void TargetGains(const Voice &v, float &l, float &r) const;
};

LibretroSoundRenderer *Renderer;

// ---------------------------------------------------------------------------
// streams: the engine fills fixed-size blocks through a callback; they are
// converted to float stereo and resampled to the output rate here.

class LibretroStream : public SoundStream
{
public:
	SoundStreamCallback callback;
	void *userdata;
	SampleType type;
	int channels, rate, blockBytes;
	std::vector<uint8_t> raw;
	std::vector<float> queue; // stereo frames waiting to be mixed
	size_t queuePos = 0;
	double frac = 0;
	float prev[2] = { 0, 0 };
	float volume = 1;
	bool playing = false, paused = false, ended = false;
	uint64_t played = 0; // frames at the stream's own rate

	LibretroStream(SoundStreamCallback cb, int buffbytes, SampleType st, ChannelConfig chans, int samplerate, void *ud)
		: callback(cb), userdata(ud), type(st), channels(chans == ChannelConfig_Stereo ? 2 : 1), rate(samplerate),
		  blockBytes(buffbytes)
	{
		raw.resize(buffbytes);
	}

	~LibretroStream() override { if (Renderer) Renderer->RemoveStream(this); }

	bool Play(bool looping, float vol) override { volume = vol; playing = true; paused = false; ended = false; return true; }
	void Stop() override { playing = false; }
	void SetVolume(float vol) override { volume = vol; }
	bool SetPaused(bool p) override { paused = p; return true; }
	bool IsEnded() override { return ended; }
	Position GetPlayPosition() override { return { played, std::chrono::nanoseconds(0) }; }

	// Pull one block from the engine into the queue; false when the stream ended.
	bool Refill()
	{
		if (queuePos > 0)
		{
			queue.erase(queue.begin(), queue.begin() + queuePos);
			queuePos = 0;
		}
		bool more = callback(this, raw.data(), blockBytes, userdata);
		int bytes = type == SampleType_Float32 ? 4 : type == SampleType_Int16 ? 2 : 1;
		int n = blockBytes / (bytes * channels);
		size_t base = queue.size();
		queue.resize(base + (size_t)n * 2);
		for (int i = 0; i < n; i++)
		{
			float s[2];
			for (int c = 0; c < channels; c++)
			{
				int k = i * channels + c;
				if (type == SampleType_Float32) s[c] = ((float *)raw.data())[k];
				else if (type == SampleType_Int16) s[c] = ((int16_t *)raw.data())[k] * (1.f / 32768.f);
				else s[c] = (raw[k] - 128) * (1.f / 128.f);
			}
			if (channels == 1) s[1] = s[0];
			queue[base + i * 2] = s[0];
			queue[base + i * 2 + 1] = s[1];
		}
		return more;
	}

	// Adds 'frames' output frames into out (stereo float).
	void MixInto(float *out, int frames, float gain)
	{
		if (!playing || paused || ended) return;
		double step = (double)rate / kRate;
		for (int i = 0; i < frames; i++)
		{
			while (queuePos + 2 > queue.size())
			{
				if (!Refill()) { ended = true; break; }
			}
			if (ended) return;
			float cur[2] = { queue[queuePos], queue[queuePos + 1] };
			float t = (float)frac;
			out[i * 2] += (prev[0] + (cur[0] - prev[0]) * t) * gain;
			out[i * 2 + 1] += (prev[1] + (cur[1] - prev[1]) * t) * gain;
			frac += step;
			while (frac >= 1.0)
			{
				frac -= 1.0;
				prev[0] = queue[queuePos];
				prev[1] = queue[queuePos + 1];
				queuePos += 2;
				played++;
				if (queuePos + 2 > queue.size() && !Refill()) { ended = true; return; }
			}
		}
	}
};

LibretroSoundRenderer::~LibretroSoundRenderer()
{
	for (auto s : streams) s->playing = false;
	streams.clear();
	if (Renderer == this) Renderer = nullptr;
}

void LibretroSoundRenderer::RemoveStream(LibretroStream *s)
{
	for (size_t i = 0; i < streams.size(); i++)
		if (streams[i] == s) { streams.erase(streams.begin() + i); return; }
}

SoundStream *LibretroSoundRenderer::CreateStream(SoundStreamCallback callback, int buffbytes, SampleType stype, ChannelConfig chans, int samplerate, void *userdata)
{
	if (buffbytes <= 0 || samplerate <= 0) return nullptr;
	auto s = new LibretroStream(callback, buffbytes, stype, chans, samplerate, userdata);
	streams.push_back(s);
	return s;
}

// ---------------------------------------------------------------------------
// samples

static void SetLoop(Sample *s, uint32_t start, uint32_t end)
{
	if (end == 0 || end > s->frames) end = s->frames;
	if (start >= end) start = 0;
	s->loopStart = start;
	s->loopEnd = end;
}

SoundHandle LibretroSoundRenderer::LoadSoundRaw(uint8_t *sfxdata, int length, int frequency, int channels, int bits, int loopstart, int loopend)
{
	SoundHandle h = { nullptr };
	if (length <= 0 || frequency <= 0 || (channels != 1 && channels != 2)) return h;
	int bytes = (bits == 16) ? 2 : (bits == 8 || bits == -8) ? 1 : 0;
	if (!bytes) return h;

	auto s = new Sample;
	s->channels = channels;
	s->rate = frequency;
	s->frames = (uint32_t)(length / (bytes * channels));
	s->data.resize((size_t)s->frames * channels);
	for (size_t i = 0; i < s->data.size(); i++)
	{
		if (bits == 16) s->data[i] = (int16_t)(sfxdata[i * 2] | (sfxdata[i * 2 + 1] << 8)) * (1.f / 32768.f);
		else if (bits == -8) s->data[i] = (int8_t)sfxdata[i] * (1.f / 128.f);
		else s->data[i] = ((int)sfxdata[i] - 128) * (1.f / 128.f);
	}
	SetLoop(s, loopstart > 0 ? (uint32_t)loopstart : 0, loopend > loopstart ? (uint32_t)loopend : 0);
	h.data = s;
	return h;
}

SoundHandle LibretroSoundRenderer::LoadSound(uint8_t *sfxdata, int length, int def_loop_start, int def_loop_end)
{
	SoundHandle h = { nullptr };
	uint32_t loop_start = 0, loop_end = ~0u;
	zmusic_bool startass = false, endass = false;
	if (def_loop_start < 0) FindLoopTags(sfxdata, length, &loop_start, &startass, &loop_end, &endass);
	else
	{
		loop_start = def_loop_start;
		loop_end = def_loop_end;
		startass = endass = true;
	}

	auto decoder = CreateDecoder(sfxdata, length, true);
	if (!decoder) return h;
	ChannelConfig chans;
	SampleType type;
	int srate;
	SoundDecoder_GetInfo(decoder, &srate, &chans, &type);
	int channels = chans == ChannelConfig_Stereo ? 2 : 1;
	int bytes = type == SampleType_Float32 ? 4 : type == SampleType_Int16 ? 2 : 1;

	std::vector<uint8_t> data(32768);
	size_t total = 0, got;
	while ((got = SoundDecoder_Read(decoder, &data[total], data.size() - total)) > 0)
	{
		total += got;
		if (data.size() - total < 4096) data.resize(data.size() * 2);
	}
	SoundDecoder_Close(decoder);
	if (total == 0 || srate <= 0) return h;

	auto s = new Sample;
	s->channels = channels;
	s->rate = srate;
	s->frames = (uint32_t)(total / (bytes * channels));
	s->data.resize((size_t)s->frames * channels);
	for (size_t i = 0; i < s->data.size(); i++)
	{
		if (type == SampleType_Float32) s->data[i] = ((float *)data.data())[i];
		else if (type == SampleType_Int16) s->data[i] = ((int16_t *)data.data())[i] * (1.f / 32768.f);
		else s->data[i] = ((int)data[i] - 128) * (1.f / 128.f);
	}

	if (!startass) loop_start = (uint32_t)((uint64_t)loop_start * srate / 1000);
	if (!endass && loop_end != ~0u) loop_end = (uint32_t)((uint64_t)loop_end * srate / 1000);
	SetLoop(s, loop_start, loop_end == ~0u ? 0 : loop_end);
	h.data = s;
	return h;
}

void LibretroSoundRenderer::UnloadSound(SoundHandle sfx)
{
	if (!sfx.data) return;
	Sample *s = (Sample *)sfx.data;
	FSoundChan *schan = soundEngine->GetChannels();
	while (schan)
	{
		FSoundChan *next = schan->NextChan;
		if (schan->SysChannel && ((Voice *)schan->SysChannel)->sample == s) StopChannel(schan);
		schan = next;
	}
	for (auto &v : voices)
		if (v.active && v.sample == s) v.active = false;
	delete s;
}

unsigned int LibretroSoundRenderer::GetMSLength(SoundHandle sfx)
{
	if (!sfx.data) return 0;
	Sample *s = (Sample *)sfx.data;
	return (unsigned)((uint64_t)s->frames * 1000 / s->rate);
}

unsigned int LibretroSoundRenderer::GetSampleLength(SoundHandle sfx)
{
	return sfx.data ? ((Sample *)sfx.data)->frames : 0;
}

// ---------------------------------------------------------------------------
// channels

Voice *LibretroSoundRenderer::FreeVoice(int priority, float distSqr, bool stealAlways)
{
	for (auto &v : voices)
		if (!v.active) return &v;

	FSoundChan *lowest = nullptr;
	for (FSoundChan *c = soundEngine->GetChannels(); c; c = c->NextChan)
	{
		if (!c->SysChannel) continue;
		if (!lowest || c->Priority < lowest->Priority ||
			(c->Priority == lowest->Priority && c->DistanceSqr > lowest->DistanceSqr))
			lowest = c;
	}
	if (lowest && (stealAlways || lowest->Priority < priority ||
		(lowest->Priority == priority && lowest->DistanceSqr > distSqr)))
		StopChannel(lowest);

	for (auto &v : voices)
		if (!v.active) return &v;
	return nullptr;
}

FISoundChannel *LibretroSoundRenderer::Start(Voice *v, SoundHandle sfx, float vol, float pitch, int chanflags, FISoundChannel *reuse_chan, float startTime)
{
	Sample *s = (Sample *)sfx.data;
	v->active = true;
	v->sample = s;
	v->volume = vol;
	v->pitch = pitch > 0.0001f ? pitch : 0.0001f;
	v->loop = (chanflags & SNDF_LOOP) != 0;
	v->area = (chanflags & SNDF_AREA) != 0;
	v->pausable = !(chanflags & SNDF_NOPAUSE);
	v->reverb = !(chanflags & SNDF_NOREVERB);
	v->held = syncing;
	v->ended = false;

	double offset = 0; // in sample frames
	double length = s->frames;
	if (!reuse_chan || reuse_chan->StartTime == 0)
		offset = startTime * s->rate;
	else if (chanflags & SNDF_ABSTIME)
		offset = (double)reuse_chan->StartTime;
	else
	{
		double secs = (double)(Libretro_GetTimeNS() - reuse_chan->StartTime) / 1e9;
		if (secs > 0) offset = secs * s->rate;
	}
	if (v->loop && length > 0) offset = fmod(offset, length);
	else if (offset > length) offset = length;
	if (offset < 0) offset = 0;
	v->pos = offset;

	FISoundChannel *chan = reuse_chan;
	if (!chan) chan = soundEngine->GetChannel(v);
	else chan->SysChannel = v;
	return chan;
}

FISoundChannel *LibretroSoundRenderer::StartSound(SoundHandle sfx, float vol, float pitch, int chanflags, FISoundChannel *reuse_chan, float startTime)
{
	if (!sfx.data) return nullptr;
	Voice *v = FreeVoice(0, 0, true);
	if (!v) return nullptr;
	v->is3d = false;
	FISoundChannel *chan = Start(v, sfx, vol, pitch, chanflags, reuse_chan, startTime);
	chan->Rolloff.RolloffType = ROLLOFF_Log;
	chan->Rolloff.RolloffFactor = 0.f;
	chan->Rolloff.MinDistance = 1.f;
	chan->DistanceSqr = 0.f;
	chan->ManualRolloff = false;
	TargetGains(*v, v->gainL, v->gainR);
	return chan;
}

FISoundChannel *LibretroSoundRenderer::StartSound3D(SoundHandle sfx, SoundListener *l, float vol, FRolloffInfo *rolloff, float distscale, float pitch, int priority, const FVector3 &pos, const FVector3 &vel, int channum, int chanflags, FISoundChannel *reuse_chan, float startTime)
{
	if (!sfx.data) return nullptr;
	float distSqr = (float)(pos - l->position).LengthSquared();
	Voice *v = FreeVoice(priority, distSqr, false);
	if (!v) return nullptr;
	v->is3d = true;
	v->position = pos;
	FISoundChannel *chan = Start(v, sfx, vol, pitch, chanflags, reuse_chan, startTime);
	chan->Rolloff = *rolloff;
	chan->DistanceScale = distscale;
	chan->DistanceSqr = distSqr;
	chan->ManualRolloff = true;
	TargetGains(*v, v->gainL, v->gainR);
	return chan;
}

void LibretroSoundRenderer::StopChannel(FISoundChannel *chan)
{
	if (!chan || !chan->SysChannel) return;
	Voice *v = (Voice *)chan->SysChannel;
	soundEngine->ChannelEnded(chan);
	v->active = false;
	v->sample = nullptr;
	if (!(chan->ChanFlags & CHANF_EVICTED)) soundEngine->SoundDone(chan);
}

void LibretroSoundRenderer::ChannelVolume(FISoundChannel *chan, float volume)
{
	if (chan && chan->SysChannel) ((Voice *)chan->SysChannel)->volume = volume;
}

void LibretroSoundRenderer::ChannelPitch(FISoundChannel *chan, float pitch)
{
	if (chan && chan->SysChannel) ((Voice *)chan->SysChannel)->pitch = pitch > 0.0001f ? pitch : 0.0001f;
}

void LibretroSoundRenderer::MarkStartTime(FISoundChannel *chan, float startTime)
{
	uint64_t now = Libretro_GetTimeNS();
	uint64_t back = (uint64_t)(startTime * 1e9);
	chan->StartTime = now > back ? now - back : 1;
}

unsigned int LibretroSoundRenderer::GetPosition(FISoundChannel *chan)
{
	if (!chan || !chan->SysChannel) return 0;
	return (unsigned)((Voice *)chan->SysChannel)->pos;
}

float LibretroSoundRenderer::GetAudibility(FISoundChannel *chan)
{
	if (!chan || !chan->SysChannel) return 0.f;
	float v = sfxVolume * ((Voice *)chan->SysChannel)->volume;
	return v * soundEngine->GetRolloff(&chan->Rolloff, sqrtf(chan->DistanceSqr) * chan->DistanceScale);
}

void LibretroSoundRenderer::Sync(bool sync)
{
	syncing = sync;
	for (auto &v : voices)
		if (v.active) v.held = sync;
}

void LibretroSoundRenderer::SetSfxPaused(bool paused, int slot)
{
	if (paused) sfxPaused |= 1 << slot;
	else sfxPaused &= ~(1 << slot);
}

void LibretroSoundRenderer::UpdateSoundParams3D(SoundListener *l, FISoundChannel *chan, bool areasound, const FVector3 &pos, const FVector3 &vel)
{
	if (!chan || !chan->SysChannel) return;
	chan->DistanceSqr = (float)(pos - l->position).LengthSquared();
	((Voice *)chan->SysChannel)->position = pos;
}

void LibretroSoundRenderer::UpdateListener(SoundListener *l)
{
	if (!l->valid) return;
	listener = *l;
	const ReverbContainer *env = l->Environment ? l->Environment : DefaultEnvironments[0];
	inWater = l->underwater || (env && env->SoftwareWater);
}

// Releases channels whose sound finished playing.
void LibretroSoundRenderer::UpdateSounds()
{
	for (FSoundChan *c = soundEngine->GetChannels(); c;)
	{
		FSoundChan *next = c->NextChan;
		if (c->SysChannel && ((Voice *)c->SysChannel)->ended) StopChannel(c);
		c = next;
	}
}

void LibretroSoundRenderer::PrintStatus()
{
	Printf("Output: libretro software mixer, %d Hz stereo, %d voices\n", kRate, kMaxVoices);
}

FString LibretroSoundRenderer::GatherStats()
{
	int n = 0;
	for (auto &v : voices) n += v.active;
	return FStringf("%d/%d voices, %d streams", n, kMaxVoices, (int)streams.size());
}

// Distance attenuation and left/right gains of a voice (centre = 1/1).
void LibretroSoundRenderer::TargetGains(const Voice &v, float &l, float &r) const
{
	l = r = 1.f;
	if (!v.is3d || !listener.valid) return;

	FVector3 d = v.position - listener.position;
	float dist = (float)d.Length();
	FISoundChannel *chan = nullptr;
	for (FSoundChan *c = soundEngine->GetChannels(); c; c = c->NextChan)
		if (c->SysChannel == &v) { chan = c; break; }
	float gain = chan ? soundEngine->GetRolloff(&chan->Rolloff, dist * chan->DistanceScale) : 1.f;
	if (gain < 0) gain = 0;

	float pan = 0;
	if (dist > 0.0004f && v.sample && v.sample->channels == 1)
	{
		// X/Z are the map plane, Y is up; angle 0 faces +X.
		float right = d.X * sinf(listener.angle) - d.Z * cosf(listener.angle);
		pan = right / dist;
		if (v.area) pan *= dist < 128.f ? dist / 128.f : 1.f;
		if (pan > 1) pan = 1;
		if (pan < -1) pan = -1;
	}
	float a = (pan + 1.f) * 0.78539816f;
	l = gain * fminf(1.f, cosf(a) * 1.41421356f);
	r = gain * fminf(1.f, sinf(a) * 1.41421356f);
}

// ---------------------------------------------------------------------------
// mixer

void LibretroSoundRenderer::Mix(int16_t *out, int frames)
{
	if (inactive == INACTIVE_Complete)
	{
		memset(out, 0, (size_t)frames * 4);
		return;
	}

	busDry.assign((size_t)frames * 2, 0.f);
	busWet.assign((size_t)frames * 2, 0.f);

	for (auto &v : voices)
	{
		if (!v.active || v.ended || !v.sample) continue;
		if (v.held || (v.pausable && sfxPaused)) continue;

		Sample *s = v.sample;
		float tl, tr;
		TargetGains(v, tl, tr);
		float vol = sfxVolume * v.volume;
		float gl0 = v.gainL * vol, gr0 = v.gainR * vol;
		float gl1 = tl * vol, gr1 = tr * vol;
		v.gainL = tl;
		v.gainR = tr;

		bool water = inWater && v.reverb;
		double step = (double)s->rate / kRate * v.pitch * (water ? kWaterPitch : 1.f);
		float *bus = water ? busWet.data() : busDry.data();
		uint32_t end = v.loop ? s->loopEnd : s->frames;
		const float *d = s->data.data();
		int ch = s->channels;
		float inv = 1.f / frames;

		for (int i = 0; i < frames; i++)
		{
			if (v.pos >= end)
			{
				if (v.loop && s->loopEnd > s->loopStart)
				{
					double len = s->loopEnd - s->loopStart;
					while (v.pos >= end) v.pos -= len;
				}
				else { v.ended = true; break; }
			}
			uint32_t i0 = (uint32_t)v.pos;
			uint32_t i1 = i0 + 1;
			if (i1 >= end) i1 = v.loop ? s->loopStart : i0;
			float t = (float)(v.pos - i0);
			float a, b;
			if (ch == 1)
			{
				a = b = d[i0] + (d[i1] - d[i0]) * t;
			}
			else
			{
				a = d[i0 * 2] + (d[i1 * 2] - d[i0 * 2]) * t;
				b = d[i0 * 2 + 1] + (d[i1 * 2 + 1] - d[i0 * 2 + 1]) * t;
			}
			float k = i * inv;
			bus[i * 2] += a * (gl0 + (gl1 - gl0) * k);
			bus[i * 2 + 1] += b * (gr0 + (gr1 - gr0) * k);
			v.pos += step;
		}
	}

	// Underwater: muffle the sounds that take part in the environment.
	if (inWater)
	{
		const float a = 0.15f;
		for (int i = 0; i < frames; i++)
		{
			lpL += a * (busWet[i * 2] - lpL);
			lpR += a * (busWet[i * 2 + 1] - lpR);
			busDry[i * 2] += lpL;
			busDry[i * 2 + 1] += lpR;
		}
	}
	else
	{
		for (size_t i = 0; i < busDry.size(); i++) busDry[i] += busWet[i];
		lpL = lpR = 0;
	}

	auto list = streams; // a callback may create or delete streams
	for (auto s : list)
		s->MixInto(busDry.data(), frames, musicVolume * s->volume);

	bool mute = inactive == INACTIVE_Mute;
	for (int i = 0; i < frames * 2; i++)
	{
		float x = mute ? 0.f : busDry[i] * 32767.f;
		if (x > 32767.f) x = 32767.f;
		if (x < -32768.f) x = -32768.f;
		out[i] = (int16_t)lrintf(x);
	}
}

} // namespace

SoundRenderer *Libretro_CreateSoundRenderer()
{
	Renderer = new LibretroSoundRenderer;
	return Renderer;
}

void LR::SoundMix(int16_t *out, int frames)
{
	if (Renderer && GSnd == Renderer) Renderer->Mix(out, frames);
	else memset(out, 0, (size_t)frames * 4);
}
