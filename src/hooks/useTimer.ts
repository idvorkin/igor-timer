import { useCallback, useEffect, useRef, useState } from "react";
import { audioService } from "../services/audioService";
import { useAudio } from "./useAudio";

export type Phase = "idle" | "prep" | "work" | "rest" | "done";

export interface TimerProfile {
	name: string;
	workTime: number;
	restTime: number;
	rounds: number;
	cycles: number;
	prepTime: number;
}

export interface TimerState {
	isRunning: boolean;
	isPaused: boolean;
	phase: Phase;
	timeLeft: number;
	currentRound: number;
	currentCycle: number;
	totalRounds: number;
	totalElapsed: number;
}

const DEFAULT_STATE: TimerState = {
	isRunning: false,
	isPaused: false,
	phase: "idle",
	timeLeft: 0,
	currentRound: 1,
	currentCycle: 1,
	totalRounds: 6,
	totalElapsed: 0,
};

// How often to look at the clock. Short, so a phase change lands close to its
// real time; the display only changes once a second.
const TICK_MS = 100;

export function useTimer(profile: TimerProfile) {
	const [state, setState] = useState<TimerState>({
		...DEFAULT_STATE,
		totalRounds: profile.rounds,
	});

	const intervalRef = useRef<number | null>(null);
	// Wall-clock times, so a throttled or suspended page catches up instead of
	// running late. Only meaningful while running.
	const startedAtRef = useRef(0);
	const phaseEndsAtRef = useRef(0);
	// When the timer was paused, to shift both times on resume
	const pausedAtRef = useRef(0);
	const stateRef = useRef(state);
	const profileRef = useRef(profile);

	// Keep refs in sync on every render
	useEffect(() => {
		stateRef.current = state;
	});

	useEffect(() => {
		profileRef.current = profile;
	});

	const { playStartBeep, playEndBeep, playCountdownBeep, playFinishBeep } = useAudio();

	const calculateTotalTime = useCallback(() => {
		// The workout ends after the last work interval, so the last rest never runs
		const intervals = Math.max(1, profile.rounds) * Math.max(1, profile.cycles);
		return (profile.workTime + profile.restTime) * intervals - profile.restTime + profile.prepTime;
	}, [profile]);

	const clearTimer = useCallback(() => {
		if (intervalRef.current) {
			clearInterval(intervalRef.current);
			intervalRef.current = null;
		}
	}, []);

	const reset = useCallback(() => {
		clearTimer();
		const newState = {
			...DEFAULT_STATE,
			totalRounds: profileRef.current.rounds,
		};
		stateRef.current = newState;
		setState(newState);
	}, [clearTimer]);

	const tick = useCallback(() => {
		const currentState = stateRef.current;
		const currentProfile = profileRef.current;

		if (!currentState.isRunning) return;

		const now = Date.now();
		let { phase, currentRound, currentCycle } = currentState;

		// Usually zero or one step; more when the page was suspended for a while
		while (phase !== "done" && now >= phaseEndsAtRef.current) {
			if (phase === "work") {
				if (currentRound < currentProfile.rounds || currentCycle < currentProfile.cycles) {
					phase = "rest";
					phaseEndsAtRef.current += currentProfile.restTime * 1000;
				} else {
					phase = "done";
				}
			} else {
				if (phase === "rest") {
					if (currentRound < currentProfile.rounds) {
						currentRound += 1;
					} else {
						currentRound = 1;
						currentCycle += 1;
					}
				}
				phase = "work";
				phaseEndsAtRef.current += currentProfile.workTime * 1000;
			}
		}

		const isDone = phase === "done";
		const endedAt = isDone ? phaseEndsAtRef.current : now;
		const newState: TimerState = {
			...currentState,
			isRunning: !isDone,
			phase,
			currentRound,
			currentCycle,
			timeLeft: isDone ? 0 : Math.ceil((phaseEndsAtRef.current - now) / 1000),
			totalElapsed: Math.floor((endedAt - startedAtRef.current) / 1000),
		};

		const phaseChanged =
			phase !== currentState.phase ||
			currentRound !== currentState.currentRound ||
			currentCycle !== currentState.currentCycle;

		if (
			!phaseChanged &&
			newState.timeLeft === currentState.timeLeft &&
			newState.totalElapsed === currentState.totalElapsed
		) {
			return;
		}

		// One sound per tick, for where the timer is now, not for every phase missed
		if (isDone) {
			clearTimer();
			playEndBeep();
			playFinishBeep();
		} else if (phaseChanged) {
			if (phase === "work") playStartBeep();
			else playEndBeep();
		} else if (newState.timeLeft <= 3 && newState.timeLeft !== currentState.timeLeft) {
			playCountdownBeep();
		}

		// Update ref immediately so next tick sees correct state
		stateRef.current = newState;
		setState(newState);
	}, [playCountdownBeep, playStartBeep, playEndBeep, playFinishBeep, clearTimer]);

	const start = useCallback(() => {
		// iOS Safari: MUST unlock audio during user gesture, BEFORE any timer/interval
		// This is the only place we can reliably resume AudioContext
		// Fire-and-forget: don't await to avoid blocking UI, but the resume happens
		// synchronously within the user gesture context which is what iOS requires
		audioService.ensureRunning();

		const currentState = stateRef.current;
		const now = Date.now();

		let newState: TimerState;
		if (currentState.isPaused) {
			// Resume
			const pausedFor = now - pausedAtRef.current;
			startedAtRef.current += pausedFor;
			phaseEndsAtRef.current += pausedFor;
			newState = { ...currentState, isRunning: true, isPaused: false };
		} else {
			// Fresh start
			startedAtRef.current = now;
			phaseEndsAtRef.current = now + profileRef.current.prepTime * 1000;
			playStartBeep();
			newState = {
				isRunning: true,
				isPaused: false,
				phase: "prep",
				timeLeft: profileRef.current.prepTime,
				currentRound: 1,
				currentCycle: 1,
				totalRounds: profileRef.current.rounds,
				totalElapsed: 0,
			};
		}

		// Update ref immediately
		stateRef.current = newState;
		setState(newState);

		// Clear any existing interval first
		clearTimer();
		intervalRef.current = window.setInterval(tick, TICK_MS);
	}, [playStartBeep, tick, clearTimer]);

	const pause = useCallback(() => {
		// Catch up first, in case the page was throttled since the last tick
		tick();
		if (!stateRef.current.isRunning) return;

		clearTimer();
		pausedAtRef.current = Date.now();
		const newState = { ...stateRef.current, isRunning: false, isPaused: true };
		stateRef.current = newState;
		setState(newState);
	}, [clearTimer, tick]);

	const toggle = useCallback(() => {
		if (stateRef.current.isRunning) {
			pause();
		} else {
			start();
		}
	}, [start, pause]);

	// Catch up at once when the page comes back, rather than on the next tick
	useEffect(() => {
		document.addEventListener("visibilitychange", tick);
		return () => document.removeEventListener("visibilitychange", tick);
	}, [tick]);

	// Cleanup on unmount
	useEffect(() => {
		return () => clearTimer();
	}, [clearTimer]);

	// Update state when profile changes (only when idle)
	useEffect(() => {
		if (!state.isRunning && !state.isPaused) {
			setState((prev) => ({
				...prev,
				totalRounds: profile.rounds,
			}));
		}
	}, [profile.rounds, state.isRunning, state.isPaused]);

	return {
		state,
		profile,
		start,
		pause,
		toggle,
		reset,
		calculateTotalTime,
	};
}
