package engine

import (
	"slices"

	"dootask-approve/internal/model"
)

// NodeFinished returns true when pendingCount <= 0 and not rejected.
func NodeFinished(pendingCount int, rejected bool) bool {
	return pendingCount <= 0 && !rejected
}

// IsAutoPass returns true when all approvers of seq[idx] are either the initiator
// or have already appeared in an earlier approver node in seq[0..idx-1].
func IsAutoPass(seq []model.NodeInfo, idx int, initiatorID int64) bool {
	if idx < 0 || idx >= len(seq) {
		return false
	}
	node := seq[idx]
	if node.Type != "approver" || len(node.ApproverIDs) == 0 {
		return false
	}
	for _, uid := range node.ApproverIDs {
		if uid == initiatorID {
			continue
		}
		seenBefore := false
		for i := 0; i < idx; i++ {
			p := seq[i]
			if p.Type == "approver" && slices.Contains(p.ApproverIDs, uid) {
				seenBefore = true
				break
			}
		}
		if !seenBefore {
			return false
		}
	}
	return true
}

// NextPendingIdx finds the next approver node index >= fromIdx that requires real action.
func NextPendingIdx(seq []model.NodeInfo, fromIdx int, initiatorID int64) int {
	idx := fromIdx
	for idx < len(seq) {
		n := seq[idx]
		if n.Type == "approver" && len(n.ApproverIDs) > 0 && !n.IsSystem && !IsAutoPass(seq, idx, initiatorID) {
			return idx
		}
		idx++
	}
	return len(seq)
}
