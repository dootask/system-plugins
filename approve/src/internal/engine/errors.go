package engine

import "dootask-approve/internal/i18n"

// EngineError carries an i18n message key and interpolation params for user-facing errors.
type EngineError struct {
	Key    string
	Params i18n.Params
}

func (e *EngineError) Error() string {
	return e.Key
}

// NewError creates an EngineError.
func NewError(key string, params ...i18n.Params) *EngineError {
	var p i18n.Params
	if len(params) > 0 {
		p = params[0]
	}
	return &EngineError{Key: key, Params: p}
}
