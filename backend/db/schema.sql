-- backend/db/schema.sql
-- Database schema for Spooky College Planner

-- Create students table
CREATE TABLE IF NOT EXISTS students (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) UNIQUE NOT NULL,
  name VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create colleges table
CREATE TABLE IF NOT EXISTS colleges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id VARCHAR(255),
  name VARCHAR(255) NOT NULL,
  state VARCHAR(50), -- full name, such as 'Massachusetts'
  location VARCHAR(255),
  majors TEXT[] NOT NULL DEFAULT '{}',
  scorecard_id VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Supplemental checklist items, one row per item, owned by one college.
-- Existing databases get this table from backend/db/migrate-majors-checklist.js.
CREATE TABLE IF NOT EXISTS college_checklist_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id UUID NOT NULL REFERENCES colleges(id) ON DELETE CASCADE,
  text VARCHAR(200) NOT NULL CHECK (btrim(text) <> ''),
  done BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create applications table
CREATE TABLE IF NOT EXISTS applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id VARCHAR(255),
  college_id UUID NOT NULL REFERENCES colleges(id) ON DELETE CASCADE,
  status VARCHAR(50) DEFAULT 'pending' CHECK (status IN ('pending', 'submitted', 'accepted', 'rejected', 'waitlisted')),
  deadline_date DATE,
  days_remaining INT,
  submitted_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create indexes for performance
CREATE INDEX IF NOT EXISTS idx_colleges_student_id ON colleges(student_id);
CREATE INDEX IF NOT EXISTS idx_applications_student_id ON applications(student_id);
CREATE INDEX IF NOT EXISTS idx_applications_college_id ON applications(college_id);
-- One application per college. Existing databases get this from backend/db/migrate-unique-application.js.
CREATE UNIQUE INDEX IF NOT EXISTS uq_applications_college_id ON applications(college_id);
CREATE INDEX IF NOT EXISTS idx_applications_deadline ON applications(deadline_date);
CREATE INDEX IF NOT EXISTS idx_checklist_college_id ON college_checklist_items(college_id);
