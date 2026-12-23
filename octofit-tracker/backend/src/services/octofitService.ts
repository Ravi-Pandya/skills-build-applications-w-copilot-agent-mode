import { Activity, Team, User, Workout } from '../models/index.js';
import mongoose from 'mongoose';

function badRequest(message: string) {
  return Object.assign(new Error(message), { status: 400 });
}

function notFound(message: string) {
  return Object.assign(new Error(message), { status: 404 });
}

function isWellFormedObjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value) && mongoose.Types.ObjectId.isValid(value);
}

export async function listActivities() {
  return Activity.find().lean();
}

export async function createActivity(input: unknown) {
  if (!input || typeof input !== 'object') throw badRequest('Valid activity fields are required');

  const { userId, teamId, type, minutes } = input as {
    userId?: unknown;
    teamId?: unknown;
    type?: unknown;
    minutes?: unknown;
  };

  if (!isWellFormedObjectId(userId) || !isWellFormedObjectId(teamId)) {
    throw badRequest('userId and teamId must be valid IDs');
  }
  if (typeof type !== 'string' || type.trim().length === 0) {
    throw badRequest('Activity type is required');
  }
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
    throw badRequest('Minutes must be a positive number');
  }

  const [user, team] = await Promise.all([
    User.findById(userId).lean(),
    Team.findById(teamId).lean(),
  ]);
  if (!user) throw badRequest('User does not exist');
  if (!team) throw badRequest('Team does not exist');

  const activity = await Activity.create({
    user: userId,
    team: teamId,
    type: type.trim(),
    minutes,
    points: minutes,
    occurredAt: new Date(),
  });
  return activity.toObject();
}

export async function listTeams() {
  return Team.find().lean();
}

export async function createTeam(input: unknown) {
  if (!input || typeof input !== 'object') throw badRequest('Valid team fields are required');

  const { name, mascot, members: rawMembers = [] } = input as {
    name?: unknown;
    mascot?: unknown;
    members?: unknown;
  };
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw badRequest('Team name is required');
  }
  if (typeof mascot !== 'string' || mascot.trim().length === 0) {
    throw badRequest('Team mascot is required');
  }
  if (!Array.isArray(rawMembers) || !rawMembers.every(isWellFormedObjectId)) {
    throw badRequest('Team members must be an array of valid user IDs');
  }

  const memberIds = [...new Set(rawMembers)];
  const users = memberIds.length
    ? await User.find({ _id: { $in: memberIds } }).select('_id team').lean()
    : [];
  if (users.length !== memberIds.length) {
    throw badRequest('Every team member must be an existing user');
  }

  const team = await Team.create({
    name: name.trim(),
    mascot: mascot.trim(),
    members: memberIds,
  });

  if (memberIds.length) {
    const previousTeamIds = users
      .map((user) => user.team)
      .filter((teamId) => teamId && teamId.toString() !== team._id.toString());
    if (previousTeamIds.length) {
      await Team.updateMany(
        { _id: { $in: previousTeamIds } },
        { $pull: { members: { $in: memberIds } } },
      );
    }
    await User.updateMany(
      { _id: { $in: memberIds } },
      { $set: { team: team._id } },
    );
  }

  return team.toObject();
}

export async function getLeaderboard() {
  const [teams, totals] = await Promise.all([
    Team.find().select('name').lean(),
    Activity.aggregate<{ _id: mongoose.Types.ObjectId; totalPoints: number }>([
      { $group: { _id: '$team', totalPoints: { $sum: '$points' } } },
    ]),
  ]);
  const pointsByTeam = new Map(totals.map(({ _id, totalPoints }) => [_id.toString(), totalPoints]));
  return teams
    .map((team) => ({ teamName: team.name, totalPoints: pointsByTeam.get(team._id.toString()) ?? 0 }))
    .sort((left, right) => right.totalPoints - left.totalPoints || left.teamName.localeCompare(right.teamName))
    .map((team, index) => ({ ...team, rank: index + 1 }));
}

export async function suggestWorkouts(userEmail: string) {
  const user = await User.findOne({ email: userEmail }).lean();
  if (!user) throw notFound('User not found');

  const [recentActivity, workouts] = await Promise.all([
    Activity.findOne({ user: user._id }).sort({ occurredAt: -1 }).lean(),
    Workout.find().lean(),
  ]);

  const goal = user.fitnessGoal.trim().toLowerCase();
  const activityType = recentActivity?.type.trim().toLowerCase();
  const goalMatchesWorkout = workouts.some((workout) => workout.focus.trim().toLowerCase() === goal);
  const preferredFocus = goalMatchesWorkout ? goal : activityType;
  const orderedWorkouts = [...workouts].sort((left, right) => {
    const leftMatches = preferredFocus && left.focus.trim().toLowerCase() === preferredFocus;
    const rightMatches = preferredFocus && right.focus.trim().toLowerCase() === preferredFocus;
    return Number(rightMatches) - Number(leftMatches) || (left.title ?? '').localeCompare(right.title ?? '');
  });

  return orderedWorkouts.map((workout) => {
    const matchesGoal = workout.focus.trim().toLowerCase() === goal;
    const matchesActivity = activityType && workout.focus.trim().toLowerCase() === activityType;
    let reason: string;
    if (matchesGoal && recentActivity) {
      reason = `Recommended for your ${user.fitnessGoal} goal and recent ${recentActivity.type} activity.`;
    } else if (matchesGoal) {
      reason = `Recommended for your ${user.fitnessGoal} fitness goal.`;
    } else if (matchesActivity) {
      reason = `Recommended based on your recent ${recentActivity?.type ?? 'activity'} activity.`;
    } else {
      reason = `A general suggestion; no workout currently matches your ${user.fitnessGoal} goal or recent activity.`;
    }
    return { ...workout, reason };
  });
}

export { User };
