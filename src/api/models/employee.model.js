'use strict';

/** Colaborador del equipo (con o sin usuario de NexCore). */
module.exports = (sequelize, DataTypes) => {
  const Employee = sequelize.define(
    'Employee',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      userId: { type: DataTypes.UUID, field: 'user_id' },
      fullName: { type: DataTypes.STRING(120), allowNull: false, field: 'full_name' },
      documentType: {
        type: DataTypes.ENUM('CC', 'CE', 'NIT', 'PASSPORT', 'OTHER'),
        field: 'document_type',
      },
      documentNumber: { type: DataTypes.STRING(40), field: 'document_number' },
      position: { type: DataTypes.STRING(100), allowNull: false },
      employmentType: {
        type: DataTypes.ENUM('employee', 'contractor', 'freelance'),
        allowNull: false,
        field: 'employment_type',
      },
      status: {
        type: DataTypes.ENUM('active', 'inactive'),
        allowNull: false,
        defaultValue: 'active',
      },
      hireDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'hire_date' },
      endDate: { type: DataTypes.DATEONLY, field: 'end_date' },
      email: { type: DataTypes.STRING(160) },
      phone: { type: DataTypes.STRING(30) },
      // DECIMAL llega como string: nunca convertir a número de JavaScript.
      hourlyCost: { type: DataTypes.DECIMAL(18, 2), field: 'hourly_cost' },
      notes: { type: DataTypes.STRING(500) },
    },
    { tableName: 'employees' }
  );

  Employee.associate = (models) => {
    Employee.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  };

  return Employee;
};
