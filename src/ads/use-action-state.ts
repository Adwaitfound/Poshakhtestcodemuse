"use client";
import { useCallback,useRef,useState } from "react";
export function useActionState<State, Payload>(action: (previous: State, payload: Payload) => Promise<State>, initial: State): [
    State,
    (payload: Payload) => Promise<void>,
    boolean
] {
    const [state, setState] = useState(initial);
    const [pending, setPending] = useState(false);
    const [failure, setFailure] = useState<unknown>(null);
    const current = useRef(initial);
    const busy = useRef(false);
    const dispatch = useCallback(async (payload: Payload) => {
        if (busy.current)
            return;
        busy.current = true;
        setPending(true);
        try {
            const next = await action(current.current, payload);
            current.current = next;
            setState(next);
        }
        catch (error) {
            setFailure(error);
        }
        finally {
            busy.current = false;
            setPending(false);
        }
    }, [action]);
    if (failure)
        throw failure;
    return [state, dispatch, pending];
}
