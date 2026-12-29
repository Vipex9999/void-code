"""Bounded, evidence-weighted prior for continuity across compactions."""

RHO = 0.90
FLOOR = 0.45

# Changed by Void Code (5.13.7802): where the tool calls around a compaction can be compared, what counts is how it
# went, not how often it happened. See observed_continuity.
ROUGH_WEIGHT = 0.85       # a boundary score of 76 (one clear sign) takes 20 %, 56 (several) 37 %
UNJUDGED_WEIGHT = 0.05    # too few calls to judge yet
WINDOW_CALLS = 20         # measure.py _RECOVERY_WINDOW_CALLS: the calls a boundary is judged by
FADE_CALLS = 40           # after that window a rough start counts half as much every 40 calls


def observed_continuity(count, events):
    """Continuity from evidence: what still matters is how the newest compaction went. One that went well costs nothing
    and clears those before it; a rough one costs by its score, half as much after FADE_CALLS more calls; of those
    before a rough or a not yet judged one, each counts half of the next."""
    newest = events[-1].get('ordinal')
    pending = isinstance(newest, int) and newest < count  # counted by the hook, not in the transcript yet
    drag = UNJUDGED_WEIGHT if pending else 0.
    for later, event in enumerate(reversed(events), start=int(pending)):
        status, score = event.get('status'), event.get('score')
        if status == 'no_concerning_signal_observed':
            break
        if status == 'needs_attention' and isinstance(score, (int, float)):
            weight = ROUGH_WEIGHT * (100 - max(0, min(100, score))) / 100
            calls = event.get('post_seg_calls')
            if isinstance(calls, (int, float)):
                weight *= .5 ** (max(0, calls - WINDOW_CALLS) / FADE_CALLS)
        else:
            weight = UNJUDGED_WEIGHT
        drag += weight * .5 ** later
    return max(FLOOR, 1 - drag), drag


def continuity(count, events):
    """Return the continuity multiplier and effective compaction count."""
    count = max(0, int(count or 0))
    events = [event for event in events if isinstance(event, dict)]
    if count and any(event.get('window_data') for event in events):
        return observed_continuity(count, events)
    # No tool calls to compare (Codex, Cursor, Hermes): the count stays the only sign.
    events = events[:count]
    effective = float(count - len(events))
    for event in events:
        pre, post = event.get('pre_tokens'), event.get('post_tokens')
        if isinstance(pre, (int, float)) and isinstance(post, (int, float)):
            size = max(.25, min(1., (pre - post) / 150000.))
        else:
            size = 1.
        restored = event.get('restore_evidence') in ('both', 'transcript', 'db')
        status = event.get('status')
        if status == 'needs_attention' or (event.get('capture_notice') and event.get('restore_evidence') == 'none'):
            evidence = 1.5
        elif status == 'no_concerning_signal_observed':
            evidence = .5 if restored else .75
        else:
            evidence = .75 if restored else 1.
        effective += size * evidence
    return FLOOR + (1 - FLOOR) * RHO ** effective, effective


def session_quality(context_tokens=None, context_window=None, model=None, compactions=0):
    """Adapt a runtime's observed current occupancy to the common scorer."""
    import measure
    measured = isinstance(context_tokens, (int, float)) and not isinstance(context_tokens, bool) and context_tokens > 0
    data = {
        'messages': [], 'tool_results': [], 'tool_result_meta': [],
        'system_reminders': [], 'reads': [], 'writes': [], 'compactions': compactions,
        'tool_calls': 0, 'agent_dispatches': [], 'decisions': [], 'total_entries': 0,
        'context_tokens': context_tokens if measured else None, 'model': model,
        'model_context_window': context_window, 'unmeasured': not measured,
    }
    result = measure.compute_quality_score(data)
    result['band'] = measure.score_to_band(result['score']) if measured else 'Unmeasured'
    return result
