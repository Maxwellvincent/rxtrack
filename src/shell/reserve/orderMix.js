// The ready set is a selectable subset. Never delete surplus reviewed questions.
export const THIRD_GOAL = 8;
export const SECOND_GOAL = 12;
export const hasPracticeMix = (second, third) => second >= SECOND_GOAL && third >= THIRD_GOAL;
export const thirdGoal = count => count < 2 ? 0 : Math.round(count * THIRD_GOAL / (SECOND_GOAL + THIRD_GOAL));
