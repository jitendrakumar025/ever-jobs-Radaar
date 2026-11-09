import { JobType } from '@ever-jobs/models';
import { inferJobTypes, inferJobTypesFromTitle, parseEmploymentTypes } from '@ever-jobs/common';

describe('parseEmploymentTypes (Spec 5026)', () => {
  it.each<[string, JobType[]]>([
    ['FULL_TIME', [JobType.FULL_TIME]],
    ['Full-time', [JobType.FULL_TIME]],
    ['Full Time', [JobType.FULL_TIME]],
    ['PART_TIME', [JobType.PART_TIME]],
    ['CONTRACTOR', [JobType.CONTRACT]],
    ['Freelance', [JobType.CONTRACT]],
    ['INTERN', [JobType.INTERNSHIP]],
    ['Internship', [JobType.INTERNSHIP]],
    ['TEMPORARY', [JobType.TEMPORARY]],
    ['FULL_TIME, CONTRACTOR', [JobType.FULL_TIME, JobType.CONTRACT]],
    ['Full-time / Part-time', [JobType.FULL_TIME, JobType.PART_TIME]],
    ['Vollzeit', [JobType.FULL_TIME]],
  ])('parseEmploymentTypes(%j)', (input, expected) => {
    expect(parseEmploymentTypes(input)).toEqual(expected);
  });

  it('ignores unknown labels and empties', () => {
    expect(parseEmploymentTypes('OTHER_STUFF')).toEqual([]);
    expect(parseEmploymentTypes('')).toEqual([]);
    expect(parseEmploymentTypes(null)).toEqual([]);
  });
});

describe('inferJobTypesFromTitle (Spec 5026)', () => {
  it.each<[string, JobType[]]>([
    ['Software Engineering Intern', [JobType.INTERNSHIP]],
    ['Summer Internship - Data', [JobType.INTERNSHIP]],
    ['Werkstudent Marketing (m/w/d)', [JobType.INTERNSHIP]],
    ['Part-time Bookkeeper', [JobType.PART_TIME]],
    ['Freelance Illustrator', [JobType.CONTRACT]],
    ['Backend Engineer (Contract)', [JobType.CONTRACT]],
    ['Data Analyst - Contract', [JobType.CONTRACT]],
    ['Warehouse Associate (Seasonal)', [JobType.TEMPORARY]],
  ])('%j → %j', (title, expected) => {
    expect(inferJobTypesFromTitle(title)).toEqual(expected);
  });

  it.each([
    'Internal Auditor',
    'International Sales Manager',
    'Contract Manager',
    'Contracts Administrator',
    'Senior Software Engineer',
    'Temporal Workflow Engineer',
  ])('does not infer anything from %j', (title) => {
    expect(inferJobTypesFromTitle(title)).toEqual([]);
  });
});

describe('inferJobTypes (Spec 5026)', () => {
  it('keeps plugin-provided jobType untouched', () => {
    expect(inferJobTypes({ jobType: [JobType.CONTRACT], employmentType: 'FULL_TIME', title: 'Intern' })).toEqual([
      JobType.CONTRACT,
    ]);
  });

  it('prefers employmentType over the title', () => {
    expect(inferJobTypes({ employmentType: 'Full-time', title: 'Growth Intern' })).toEqual([JobType.FULL_TIME]);
  });

  it('falls back to the title', () => {
    expect(inferJobTypes({ title: 'Growth Intern' })).toEqual([JobType.INTERNSHIP]);
  });

  it('returns null when there is no evidence (never guesses full-time)', () => {
    expect(inferJobTypes({ title: 'Product Designer' })).toBeNull();
    expect(inferJobTypes({})).toBeNull();
  });
});
