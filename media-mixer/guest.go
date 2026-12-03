package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/livekit/protocol/livekit"
	"github.com/twitchtv/twirp"
)

const (
	defaultGuestBroadcastSeconds = 10
	maxGuestBroadcastSeconds     = int((1<<63 - 1) / int64(time.Second))

	guestLookupTimeout = 5 * time.Second
)

func (m *mediaMixer) updateGuestBroadcastSeconds(seconds int) {
	m.mu.Lock()
	changed := m.guestBroadcastSeconds != seconds
	m.guestBroadcastSeconds = seconds
	m.mu.Unlock()

	// While a guest is still attaching or waiting for the mixer to start, the
	// timer is armed by applySourceLocked or the failed-attach cleanup.
	if changed && m.guestBroadcastAttached() {
		m.scheduleGuestBroadcastExpiry()
	}
}

func (m *mediaMixer) guestBroadcastAttached() bool {
	m.mu.Lock()
	defer m.mu.Unlock()

	return m.guestBroadcast != nil && sameStudioVideo(m.guestBroadcast, m.broadcasted)
}

func (m *mediaMixer) broadcastGuestLocked(guest *studioVideo) error {
	m.mu.Lock()
	sameGuest := m.guestBroadcast != nil &&
		m.guestBroadcast.participantIdentity == guest.participantIdentity
	m.guestBroadcast = guest
	if !sameGuest {
		m.cancelGuestBroadcastExpiryLocked()
	}
	running := m.running
	m.mu.Unlock()

	// A successful repeated click for the same guest keeps the original
	// timeout. The new timer is armed by applySourceLocked once the source is
	// attached; a failed switch cleans up a guest that is not on air.
	if !running {
		return nil
	}

	if _, err := m.ensurePipelineLocked(); err != nil {
		if !m.guestBroadcastAttached() {
			m.scheduleGuestBroadcastExpiry()
		}
		return err
	}
	if err := m.reconcileLocked(); err != nil {
		// Fall back to the time-based cleanup so a guest that failed to attach
		// does not override the studio source indefinitely. An already attached
		// guest keeps its original timeout.
		if !m.guestBroadcastAttached() {
			m.scheduleGuestBroadcastExpiry()
		}
		return err
	}
	return nil
}

func (m *mediaMixer) scheduleGuestBroadcastExpiry() {
	m.mu.Lock()
	defer m.mu.Unlock()

	m.cancelGuestBroadcastExpiryLocked()
	timerID := m.guestBroadcastTimerID

	seconds := m.guestBroadcastSeconds
	if seconds <= 0 {
		seconds = defaultGuestBroadcastSeconds
	}
	m.guestBroadcastTimer = time.AfterFunc(time.Duration(seconds)*time.Second, func() {
		m.expireGuestBroadcast(timerID)
	})
}

func (m *mediaMixer) cancelGuestBroadcastExpiryLocked() {
	m.guestBroadcastTimerID++
	if m.guestBroadcastTimer != nil {
		m.guestBroadcastTimer.Stop()
		m.guestBroadcastTimer = nil
	}
}

func (m *mediaMixer) expireGuestBroadcast(timerID uint64) {
	m.opsMu.Lock()
	defer m.opsMu.Unlock()

	m.mu.Lock()
	if m.guestBroadcastTimerID != timerID || m.guestBroadcast == nil {
		m.mu.Unlock()
		return
	}
	m.guestBroadcast = nil
	m.guestBroadcastTimer = nil
	m.mu.Unlock()

	if err := m.reconcileLocked(); err != nil {
		log.Printf("stop guest broadcast: %v", err)
	}
}

func (m *mediaMixer) clearGuestBroadcastLocked() {
	m.cancelGuestBroadcastExpiryLocked()
	m.guestBroadcast = nil
}

func (m *mediaMixer) findGuestVideo(participantIdentity string) (*studioVideo, error) {
	if m.guestLookup != nil {
		return m.guestLookup(participantIdentity)
	}
	return m.findVideoInRoom(participantIdentity, m.config.GuestRoom)
}

func (m *mediaMixer) findMosaicVideo(participantIdentity string) (*studioVideo, error) {
	if m.mosaicLookup != nil {
		return m.mosaicLookup(participantIdentity)
	}
	if m.config.MosaicRoom == "" || m.config.MosaicRoom == m.config.GuestRoom {
		return nil, nil
	}
	return m.findVideoInRoom(participantIdentity, m.config.MosaicRoom)
}

func (m *mediaMixer) findVideoInRoom(participantIdentity, room string) (*studioVideo, error) {
	if m.guestClient == nil || room == "" {
		return nil, nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), guestLookupTimeout)
	defer cancel()

	participant, err := m.guestClient.GetParticipant(ctx, &livekit.RoomParticipantIdentity{
		Room:     room,
		Identity: participantIdentity,
	})
	if err != nil {
		return nil, guestLookupFailure(participantIdentity, room, err)
	}

	for _, track := range participant.Tracks {
		if track.Type != livekit.TrackType_VIDEO {
			continue
		}
		return &studioVideo{
			participantIdentity: participant.Identity,
			participantName:     participant.Name,
			participantSID:      participant.Sid,
			publicationSID:      track.Sid,
			publishedAt:         time.Now(),
			room:                room,
		}, nil
	}
	return nil, nil
}

func guestLookupFailure(participantIdentity, room string, err error) error {
	if err == nil {
		return nil
	}

	var twirpErr twirp.Error
	if errors.As(err, &twirpErr) && twirpErr.Code() == twirp.NotFound {
		return nil
	}
	return fmt.Errorf("look up participant %q in room %q: %w", participantIdentity, room, err)
}

func roomServiceURL(livekitURL string) string {
	switch {
	case strings.HasPrefix(livekitURL, "ws://"):
		return "http://" + strings.TrimPrefix(livekitURL, "ws://")
	case strings.HasPrefix(livekitURL, "wss://"):
		return "https://" + strings.TrimPrefix(livekitURL, "wss://")
	default:
		return livekitURL
	}
}
