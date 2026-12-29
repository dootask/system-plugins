package api

import (
	"context"
	"log"
	"time"

	"dootask-approve/internal/repo"
)

const badgeMenuKey = "home"

func (h *Handler) canSyncBadge() bool {
	return h.dootask != nil && h.cfg.AppID != "" && h.cfg.AppSecret != ""
}

// SyncUserBadgesAsync recalculates exact pending todo counts for the given users and pushes them to DooTask.
func (h *Handler) SyncUserBadgesAsync(userIDs ...int64) {
	if !h.canSyncBadge() || len(userIDs) == 0 {
		return
	}
	seen := make(map[int64]struct{}, len(userIDs))
	unique := make([]int64, 0, len(userIDs))
	for _, uid := range userIDs {
		if uid <= 0 {
			continue
		}
		if _, ok := seen[uid]; ok {
			continue
		}
		seen[uid] = struct{}{}
		unique = append(unique, uid)
	}
	if len(unique) == 0 {
		return
	}

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		conn := h.dbMgr.DB()
		for _, uid := range unique {
			cnt, err := repo.CountPendingInstsForUser(conn, uid)
			if err != nil {
				continue
			}
			if err := h.dootask.SetAppBadge(ctx, h.cfg.AppID, h.cfg.AppSecret, uid, cnt, badgeMenuKey); err != nil {
				log.Printf("[approve] sync badge userid=%d count=%d failed: %v", uid, cnt, err)
			}
		}
	}()
}

// SyncAllBadgesAsync syncs current pending counts for all users with active todos,
// and clears badges (count=0) for any extraUserIDs that no longer have pending todos.
func (h *Handler) SyncAllBadgesAsync(extraUserIDs ...int64) {
	if !h.canSyncBadge() {
		return
	}
	extras := append([]int64(nil), extraUserIDs...)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		conn := h.dbMgr.DB()
		counts, err := repo.ListAllPendingCounts(conn)
		if err != nil {
			log.Printf("[approve] list pending badge counts failed: %v", err)
			return
		}
		for uid, cnt := range counts {
			if err := h.dootask.SetAppBadge(ctx, h.cfg.AppID, h.cfg.AppSecret, uid, cnt, badgeMenuKey); err != nil {
				log.Printf("[approve] sync all badge userid=%d count=%d failed: %v", uid, cnt, err)
			}
		}
		seenExtra := make(map[int64]struct{}, len(extras))
		for _, uid := range extras {
			if uid <= 0 {
				continue
			}
			if _, ok := counts[uid]; ok {
				continue
			}
			if _, dup := seenExtra[uid]; dup {
				continue
			}
			seenExtra[uid] = struct{}{}
			if err := h.dootask.SetAppBadge(ctx, h.cfg.AppID, h.cfg.AppSecret, uid, 0, badgeMenuKey); err != nil {
				log.Printf("[approve] clear badge userid=%d failed: %v", uid, err)
			}
		}
	}()
}
